import "server-only";
import { randomInt } from "node:crypto";
import { after } from "next/server";
import { and, desc, eq, gte, isNull, schema, withUser, type RecEventKind, type Tx } from "@nutrilens/db";
import type { OptionBrief, ResultSnapshot } from "@/lib/catalogue-types";
import { config } from "./config";
import { decrypt, encrypt } from "./crypto";
import { getDb } from "./db";
import type { Features } from "./rec-features";
import { PRODUCT_ID_RE, UUID_RE } from "./snapshots";

/**
 * Recommendation events (docs/recommender.md, docs/analytics.md): what a consenting, signed-in
 * person was shown as options and what they did next. Personal data, kept apart from the
 * anonymous counters in analytics.ts.
 *
 * - Nothing is written without an active "recommendation_training" consent, a separate opt-in
 *   that is never pre-ticked. Withdrawing it deletes the person's events at once.
 * - Rows are owner-only (row-level security), go with the account and with the scan, and the
 *   feature snapshot is encrypted with the key used for stored results, bound to the owner.
 * - The Python side can't read this table. Events leave only through scripts/ops/export-training.ts,
 *   which drops user ids and rare condition combinations first.
 * - Logging must never break or slow a request: it runs after the response and swallows errors.
 */

export const REC_CONSENT = "recommendation_training" as const;
/** Share of impressions whose first three options are shown in a random order (to measure position bias). */
export const SHUFFLE_ONE_IN = 10;
/** A save or a log counts for an impression this many days back. */
export const FOLLOW_UP_DAYS = 30;

export const recAad = (userId: string) => `rec:${userId}`;

export function sealFeatures(userId: string, features: Features): string {
  return encrypt(JSON.stringify(features), config.dataKey, recAad(userId));
}

export function openFeatures(userId: string, enc: string | null): Features | null {
  if (!enc) return null;
  try {
    const v = JSON.parse(decrypt(enc, config.dataKey, recAad(userId))) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Features) : null;
  } catch {
    return null;
  }
}

const activeRecConsent = (tx: Tx) =>
  tx
    .select({ id: schema.consents.id })
    .from(schema.consents)
    .where(and(eq(schema.consents.purpose, REC_CONSENT), isNull(schema.consents.withdrawnAt)))
    .limit(1);

/** True when this person has opted in to recommendation events. */
export async function recConsentActive(userId: string): Promise<boolean> {
  const db = await getDb();
  const [c] = await withUser(db, userId, (tx) => activeRecConsent(tx));
  return !!c;
}

/** The options a result offers, in the order shown: checked ones first, then the others. */
export function shownOptions(snap: Pick<ResultSnapshot, "alternatives" | "unverifiedOptions">): OptionBrief[] {
  return [...snap.alternatives, ...(snap.unverifiedOptions ?? [])];
}

/**
 * The same result with its options in a random order, each tier on its own: a product staff
 * haven't checked is never moved among the checked ones, so the labels on the page stay true.
 * `changed` is false when there was nothing to reorder (fewer than two options in every tier).
 */
export function shuffleOptions(snap: ResultSnapshot, pick: (n: number) => number = randomInt): { snapshot: ResultSnapshot; changed: boolean } {
  const mix = (items: OptionBrief[]): OptionBrief[] => {
    const head = items.slice(0, 3);
    for (let i = head.length - 1; i > 0; i--) {
      const j = pick(i + 1);
      [head[i], head[j]] = [head[j]!, head[i]!];
    }
    return [...head, ...items.slice(3)];
  };
  const alternatives = mix(snap.alternatives);
  const unverifiedOptions = mix(snap.unverifiedOptions ?? []);
  const before = shownOptions(snap).map((o) => o.id).join("|");
  const after_ = [...alternatives, ...unverifiedOptions].map((o) => o.id).join("|");
  if (before === after_) return { snapshot: snap, changed: false };
  return { snapshot: { ...snap, alternatives, ...(snap.unverifiedOptions ? { unverifiedOptions } : {}) }, changed: true };
}

/** One in SHUFFLE_ONE_IN impressions. */
export const shouldShuffle = (pick: (n: number) => number = randomInt) => pick(SHUFFLE_ONE_IN) === 0;

/** Runs after the response when there is one; at once in scripts and tests. Never throws. */
function later(fn: () => Promise<unknown>): void {
  const safe = () => fn().catch(() => {});
  try {
    after(safe);
  } catch {
    void safe();
  }
}

export interface Impression {
  /** The stored scan: its id is the impression id, so the page needs no lookup to link an option. */
  scanId: string;
  snapshot: ResultSnapshot;
  /** By option id, from buildResultDetailed(). */
  features: Record<string, Features> | null;
  shuffled: boolean;
}

/**
 * Stores one "shown" row per option of a stored result, each with its encrypted feature
 * snapshot. Writes nothing without the consent. Awaitable for tests; app code calls logShown().
 */
export async function writeShown(userId: string, imp: Impression): Promise<number> {
  const options = shownOptions(imp.snapshot).slice(0, 10);
  if (!options.length || !UUID_RE.test(imp.scanId)) return 0;
  const db = await getDb();
  return withUser(db, userId, async (tx) => {
    if (!(await activeRecConsent(tx)).length) return 0;
    const rows = options.map((o, i) => {
      const f = imp.features?.[o.id];
      return {
        userId,
        scanId: imp.scanId,
        impressionId: imp.scanId,
        productId: imp.snapshot.product.id,
        candidateId: o.id,
        position: i + 1,
        event: "shown" as const,
        ranker: (imp.snapshot.ranker ?? "rules").slice(0, 60),
        shuffled: imp.shuffled,
        featuresEnc: f ? sealFeatures(userId, f) : null,
      };
    });
    const done = await tx.insert(schema.recEvents).values(rows).onConflictDoNothing().returning({ id: schema.recEvents.id });
    return done.length;
  });
}

export function logShown(userId: string, imp: Impression): void {
  later(() => writeShown(userId, imp));
}

/**
 * Records that the person did something with an option they were shown. The "shown" row must be
 * their own (row-level security): an impression id from someone else's link records nothing.
 * `impressionId`: that impression; without it, their newest impression of the candidate in the
 * last FOLLOW_UP_DAYS days.
 */
export async function writeFollowUp(userId: string, event: Exclude<RecEventKind, "shown">, candidateId: string, impressionId?: string): Promise<boolean> {
  if (!PRODUCT_ID_RE.test(candidateId) || (impressionId !== undefined && !UUID_RE.test(impressionId))) return false;
  const db = await getDb();
  return withUser(db, userId, async (tx) => {
    if (!(await activeRecConsent(tx)).length) return false;
    const [shown] = await tx
      .select()
      .from(schema.recEvents)
      .where(
        and(
          eq(schema.recEvents.event, "shown"),
          eq(schema.recEvents.candidateId, candidateId),
          impressionId ? eq(schema.recEvents.impressionId, impressionId) : gte(schema.recEvents.createdAt, new Date(Date.now() - FOLLOW_UP_DAYS * 86_400_000)),
        ),
      )
      .orderBy(desc(schema.recEvents.createdAt))
      .limit(1);
    if (!shown) return false;
    const done = await tx
      .insert(schema.recEvents)
      .values({
        userId,
        scanId: shown.scanId,
        impressionId: shown.impressionId,
        productId: shown.productId,
        candidateId,
        position: shown.position,
        event,
        ranker: shown.ranker,
        shuffled: shown.shuffled,
      })
      .onConflictDoNothing()
      .returning({ id: schema.recEvents.id });
    return done.length > 0;
  });
}

export function logFollowUp(userId: string, event: Exclude<RecEventKind, "shown">, candidateId: string, impressionId?: string): void {
  later(() => writeFollowUp(userId, event, candidateId, impressionId));
}

/** Everything this person's events hold. Inside the caller's transaction (consent withdrawal, health data deletion). */
export async function deleteRecEvents(tx: Tx): Promise<number> {
  return (await tx.delete(schema.recEvents).returning({ id: schema.recEvents.id })).length;
}

/**
 * The person's last saved or eaten product ids, newest first: sent to the recommender service
 * (as ids only, with no user id) for the taste tie-break.
 */
export async function recentHistory(userId: string, limit = 20): Promise<string[]> {
  const db = await getDb();
  const [saved, eaten] = await withUser(db, userId, async (tx) => [
    await tx.select({ id: schema.savedProducts.productId, at: schema.savedProducts.createdAt }).from(schema.savedProducts).orderBy(desc(schema.savedProducts.createdAt)).limit(limit),
    await tx.select({ id: schema.consumptionLogs.productId, at: schema.consumptionLogs.eatenAt }).from(schema.consumptionLogs).orderBy(desc(schema.consumptionLogs.eatenAt)).limit(limit),
  ] as const);
  const out: string[] = [];
  for (const r of [...saved, ...eaten].sort((a, b) => b.at.getTime() - a.at.getTime())) {
    if (r.id && PRODUCT_ID_RE.test(r.id) && !out.includes(r.id)) out.push(r.id);
    if (out.length >= limit) break;
  }
  return out;
}
