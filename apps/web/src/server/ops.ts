import "server-only";
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { headers } from "next/headers";
import { and, gte, schema, sql } from "@nutrilens/db";
import { pickClientIp } from "./client-ip";
import { config } from "./config";
import { getDb } from "./db";
import type { EmailMessage } from "./email-templates";
import { redactErrorMessage } from "./redact";

/* ------------------------------------------------------------------------------------------
 * Operational helpers: client IP, rate limiting, audit log, CAPTCHA, email/SMS delivery.
 * ---------------------------------------------------------------------------------------- */

/** Client IP. X-Forwarded-For is spoofable, so only the entry our own proxy added is used (see ./client-ip). */
export async function clientIp(): Promise<string> {
  if (config.proxy.mode === "none") return "direct";
  const h = await headers();
  return pickClientIp((n) => h.get(n), config.proxy);
}

/**
 * Fixed-window rate limit stored in Postgres (works across server instances).
 * Returns true if the action is allowed.
 */
export async function rateLimit(key: string, limit: number, windowSec: number): Promise<boolean> {
  const db = await getDb();
  const now = new Date();
  const windowStart = new Date(Math.floor(now.getTime() / (windowSec * 1000)) * windowSec * 1000);
  const rows = await db
    .insert(schema.rateLimits)
    .values({ key, windowStart, count: 1 })
    .onConflictDoUpdate({
      target: schema.rateLimits.key,
      set: {
        count: sql`CASE WHEN ${schema.rateLimits.windowStart} = ${windowStart} THEN ${schema.rateLimits.count} + 1 ELSE 1 END`,
        windowStart,
      },
    })
    .returning({ count: schema.rateLimits.count });
  return (rows[0]?.count ?? 1) <= limit;
}

/** Append-only audit trail. Never put health data, passwords, codes or tokens in metadata. */
export async function audit(action: string, opts: { actorId?: string | null; target?: string; metadata?: Record<string, unknown> } = {}) {
  const db = await getDb();
  await db.insert(schema.auditLog).values({ action, actorId: opts.actorId ?? null, target: opts.target, metadata: opts.metadata });
}

/**
 * Cloudflare Turnstile (loophole W10). With no secret configured the check is skipped and the
 * rate limits alone apply, except for `costly` actions (an SMS costs money per message): in
 * production those are refused until Turnstile is set up.
 */
export async function verifyCaptcha(token: unknown, opts: { costly?: boolean } = {}): Promise<boolean> {
  if (!config.turnstile.secretKey) return !opts.costly || !config.isProd || config.e2e;
  if (typeof token !== "string" || !token || token.length > 2048) return false;
  try {
    const body = new URLSearchParams({ secret: config.turnstile.secretKey, response: token });
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body, signal: AbortSignal.timeout(5000) });
    const data = (await res.json()) as { success?: boolean };
    return data.success === true;
  } catch {
    return false;
  }
}

async function toOutbox(channel: "email" | "sms", to: string, subject: string | null, body: string) {
  const db = await getDb();
  await db.insert(schema.outbox).values({ channel, to, subject, body });
  if (config.outboxFile) {
    await mkdir(dirname(config.outboxFile), { recursive: true });
    await appendFile(config.outboxFile, JSON.stringify({ channel, to, subject, body, at: new Date().toISOString() }) + "\n");
  }
}

/** Sends one email built by ./email-templates (HTML plus a plain-text copy). The dev outbox keeps the text. */
export async function sendEmail(to: string, msg: EmailMessage): Promise<void> {
  if (!config.email.resendKey) return toOutbox("email", to, msg.subject, msg.text);
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${config.email.resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: config.email.from,
      to: [to],
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
      ...(config.email.replyTo ? { reply_to: config.email.replyTo } : {}),
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Email provider error ${res.status}`);
}

/**
 * For emails that are a courtesy (welcome, security notice): a delivery failure is logged and
 * the action that triggered it still succeeds.
 */
export async function trySendEmail(to: string, msg: EmailMessage, what: string): Promise<boolean> {
  try {
    await sendEmail(to, msg);
    return true;
  } catch (e) {
    console.error(JSON.stringify({ level: "error", at: new Date().toISOString(), message: `${what} email failed: ${redactErrorMessage(e)}` }));
    return false;
  }
}

/** SMS with a global daily spending cap. Returns false if the cap is reached. */
export async function sendSms(to: string, text: string): Promise<boolean> {
  const day = new Date().toISOString().slice(0, 10);
  if (!(await rateLimit(`sms:global:${day}`, config.sms.dailyCap, 86_400))) {
    await audit("sms.daily_cap_reached", { metadata: { day } });
    return false;
  }
  if (!config.sms.termiiKey) {
    // The outbox is for development. In production a code written there is never sent and
    // sits in the database in plain text (finding S-12): refuse instead.
    if (process.env.NODE_ENV === "production" && !config.e2e) {
      await audit("sms.not_configured");
      return false;
    }
    await toOutbox("sms", to, null, text);
    return true;
  }
  const res = await fetch("https://api.ng.termii.com/api/sms/send", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ api_key: config.sms.termiiKey, to: to.replace("+", ""), from: config.sms.senderId, sms: text, type: "plain", channel: "dnd" }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`SMS provider error ${res.status}`);
  return true;
}

/** Recent outbox rows for the dev-only outbox page. */
export async function recentOutbox(limit = 20) {
  const db = await getDb();
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  return db.select().from(schema.outbox).where(and(gte(schema.outbox.createdAt, since))).orderBy(sql`${schema.outbox.id} DESC`).limit(limit);
}

