import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { schema } from "@nutrilens/db";
import { config } from "./config";
import { getDb } from "./db";
import { clientIp, rateLimit } from "./ops";
import type { Session } from "./session";
import { storage } from "./storage";

/**
 * Direct-to-storage photo uploads (loophole S3, hardened Nov 2026).
 *
 * Photo bytes never reach the app in a request:
 * 1. The signed-in browser asks for a ticket for ONE photo of a declared type and size.
 * 2. It PUTs the photo straight into quarantine/<uuid>.upload in the private bucket, using a
 *    presigned URL that only accepts that exact size and type, for ten minutes.
 * 3. Forms send only the ticket. takeUpload() checks it belongs to this account, reads the
 *    object out of quarantine, deletes it there and hands it to cleanPhoto() (byte sniffing,
 *    pixel limits, re-encode to WebP, all metadata dropped) before anything is kept or shown.
 *
 * Tickets are HMAC-signed with the session secret and bound to the account, so a ticket can't
 * be used by anyone else, and each one works once. Bots are held back by sign-in, the daily
 * and per-IP ticket limits below, and Turnstile on the forms that use the tickets.
 */

export const UPLOAD_TYPES = { "image/jpeg": "j", "image/png": "p", "image/webp": "w" } as const;
export type UploadType = keyof typeof UPLOAD_TYPES;
const TYPE_OF: Record<string, UploadType> = { j: "image/jpeg", p: "image/png", w: "image/webp" };

const TICKET = /^([0-9a-f-]{36})\.(\d{10})\.([jpw])\.(\d{1,9})\.([A-Za-z0-9_-]{43})$/;

export interface Ticket {
  id: string;
  exp: number;
  type: UploadType;
  bytes: number;
}

function sign(userId: string, t: Omit<Ticket, "type"> & { type: string }): string {
  return createHmac("sha256", config.sessionSecret)
    .update(`nl-upload\u0000${userId}\u0000${t.id}\u0000${t.exp}\u0000${t.type}\u0000${t.bytes}`)
    .digest("base64url");
}

export function makeTicket(userId: string, type: UploadType, bytes: number, now = Date.now()): { ticket: string; t: Ticket } {
  const t: Ticket = { id: randomUUID(), exp: Math.floor(now / 1000) + config.uploads.ttlSeconds, type, bytes };
  const code = UPLOAD_TYPES[type];
  return { ticket: `${t.id}.${t.exp}.${code}.${t.bytes}.${sign(userId, { ...t, type: code })}`, t };
}

/** The ticket's contents if it is well formed, signed for this account and not expired. */
export function readTicket(userId: string, ticket: unknown, now = Date.now()): Ticket | null {
  if (typeof ticket !== "string" || ticket.length > 200) return null;
  const m = TICKET.exec(ticket);
  if (!m) return null;
  const [, id, exp, code, bytes, sig] = m as unknown as [string, string, string, string, string, string];
  const expected = Buffer.from(sign(userId, { id, exp: Number(exp), type: code, bytes: Number(bytes) }));
  const given = Buffer.from(sig);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  if (Number(exp) * 1000 < now) return null;
  return { id, exp: Number(exp), type: TYPE_OF[code]!, bytes: Number(bytes) };
}

export const quarantineKey = (id: string) => `quarantine/${id}.upload`;

export type IssueResult =
  | { ok: true; ticket: string; url: string; headers: Record<string, string>; expiresAt: number }
  | { ok: false; status: number; error: string };

/** Step 1: a ticket and presigned URL for one photo. */
export async function issueUpload(session: Session, input: { contentType: unknown; bytes: unknown }): Promise<IssueResult> {
  const type = typeof input.contentType === "string" && input.contentType in UPLOAD_TYPES ? (input.contentType as UploadType) : null;
  if (!type) return { ok: false, status: 415, error: "Use a JPEG, PNG or WebP photo." };
  const bytes = input.bytes;
  if (typeof bytes !== "number" || !Number.isInteger(bytes) || bytes < 1) return { ok: false, status: 400, error: "That photo is empty." };
  if (bytes > config.submissions.maxPhotoBytes) return { ok: false, status: 413, error: "That photo is too large (10 MB at most)." };
  const ip = await clientIp();
  if (!(await rateLimit(`upload-ip:${ip}`, config.uploads.perIpPerHour, 3600)) || !(await rateLimit(`upload:${session.userId}`, config.uploads.perUserPerDay, 86_400))) {
    return { ok: false, status: 429, error: "Too many photos today. Please try again tomorrow." };
  }
  const { ticket, t } = makeTicket(session.userId, type, bytes);
  const { url, headers } = await storage().uploadUrl(quarantineKey(t.id), type, bytes, config.uploads.ttlSeconds, ticket);
  return { ok: true, ticket, url, headers, expiresAt: t.exp * 1000 };
}

/**
 * Step 3: the uploaded bytes for a ticket, taken out of quarantine (deleted there either way).
 * Null if the ticket isn't this account's, has expired, was already used, or nothing was uploaded.
 * The caller MUST still run cleanPhoto() on the result.
 */
export async function takeUpload(session: Session, ticket: unknown): Promise<Buffer | null> {
  const t = readTicket(session.userId, ticket);
  if (!t) return null;
  // Once only, even for two requests racing with the same ticket.
  // An insert-once row, not a rate-limit window: a window rolls over (finding S-13).
  const db = await getDb();
  const first = await db
    .insert(schema.rateLimits)
    .values({ key: `upload-used:${t.id}`, windowStart: new Date(), count: 1 })
    .onConflictDoNothing()
    .returning({ key: schema.rateLimits.key });
  if (!first.length) return null;
  const key = quarantineKey(t.id);
  try {
    const data = await storage().get(key);
    if (!data || data.length !== t.bytes) return null;
    return data;
  } finally {
    await storage().delete(key).catch(() => {});
  }
}
