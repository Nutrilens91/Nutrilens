import "server-only";
import { after } from "next/server";
import { desc, gte, schema, sql, type Db } from "@nutrilens/db";
import { getDb } from "./db";

/**
 * Privacy-respecting analytics (loophole P8; docs/analytics.md).
 *
 * The ONLY thing stored is a counter per (UTC day, event name) in `analytics_daily`.
 * - No user ids, session ids, IP addresses, cookies, user agents, product ids or barcodes.
 * - Event names come from the fixed allow-list below; nothing a user types can become an event.
 * - Never name an event after a health condition, allergy or result for a person
 *   ("scan.result.not_suitable" would reveal health data in aggregate per day for a small beta).
 * - Counting must never break or slow the request: it runs after the response and swallows errors.
 *
 * Adding an event: add it here AND to docs/analytics.md in the same change.
 */

export const EVENTS = [
  // /api/scans: how people reach a product (camera, photo, typed, search pick, re-check)
  "scan.method.scan",
  "scan.method.photo",
  "scan.method.manual",
  "scan.method.search",
  "scan.method.recheck",
  // /api/scans: barcode lookup outcomes
  "scan.lookup.hit",
  "scan.lookup.off_hit",
  "scan.lookup.miss",
  "scan.lookup.invalid",
  // /api/scans: what happened next
  "scan.created",
  "scan.guest_redirect",
  "scan.onboarding_redirect",
  "scan.rate_limited",
  // /browse/scan (guest barcode lookup page)
  "guest_scan.lookup.hit",
  "guest_scan.lookup.off_hit",
  "guest_scan.lookup.miss",
  "guest_scan.lookup.invalid",
  "guest_scan.rate_limited",
  // search: Open Food Facts name search (worldwide), when our catalogue has few matches
  "search.off.shown",
  "search.off.none",
  "search.off.unavailable",
  // accounts
  "signup.requested",
  "signup.refused",
  "signup.invite_refused",
  "onboarding.completed",
  // results.ts: what ordered the options when the learned recommender is on (docs/recommender.md).
  // Counted when a result is worked out (not when a cached one is reused), never per person.
  "rec.served.ml",
  "rec.fallback.timeout",
  "rec.fallback.invalid",
  "rec.fallback.error",
  "rec.related_category",
] as const;

export type AnalyticsEvent = (typeof EVENTS)[number];

const ALLOWED = new Set<string>(EVENTS);
/** Same pattern as the CHECK constraint on analytics_daily.event (migration 0005). */
export const EVENT_PATTERN = /^[a-z0-9_.]{2,60}$/;

export function isAllowedEvent(event: string): event is AnalyticsEvent {
  return ALLOWED.has(event) && EVENT_PATTERN.test(event);
}

/** Adds one to today's counter. Exported for tests and scripts; app code calls track(). */
export async function countEvent(db: Db, event: AnalyticsEvent, now = new Date()): Promise<void> {
  if (!isAllowedEvent(event)) return;
  const day = now.toISOString().slice(0, 10);
  await db
    .insert(schema.analyticsDaily)
    .values({ day, event, count: 1 })
    .onConflictDoUpdate({ target: [schema.analyticsDaily.day, schema.analyticsDaily.event], set: { count: sql`${schema.analyticsDaily.count} + 1` } });
}

async function safeCount(event: AnalyticsEvent) {
  try {
    await countEvent(await getDb(), event);
  } catch {
    /* analytics must never break a request; nothing about the request is logged */
  }
}

/**
 * Counts an event after the response is sent. Takes nothing but the event name, by design:
 * there is no way to attach who, where or what product.
 */
export function track(event: AnalyticsEvent): void {
  if (!isAllowedEvent(event)) return;
  try {
    after(() => safeCount(event));
  } catch {
    // Outside a request (scripts, tests): count now.
    void safeCount(event);
  }
}

export interface AnalyticsRow {
  event: string;
  last7: number;
  last30: number;
  days: number;
}

/** Totals per event for the admin launch page. */
export async function analyticsSummary(days = 30, now = new Date()): Promise<AnalyticsRow[]> {
  const db = await getDb();
  const from30 = new Date(now.getTime() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const from7 = new Date(now.getTime() - 6 * 86_400_000).toISOString().slice(0, 10);
  const rows = await db
    .select({
      event: schema.analyticsDaily.event,
      last30: sql<number>`sum(${schema.analyticsDaily.count})::int`,
      last7: sql<number>`coalesce(sum(${schema.analyticsDaily.count}) FILTER (WHERE ${schema.analyticsDaily.day} >= ${from7}::date), 0)::int`,
      days: sql<number>`count(DISTINCT ${schema.analyticsDaily.day})::int`,
    })
    .from(schema.analyticsDaily)
    .where(gte(schema.analyticsDaily.day, from30))
    .groupBy(schema.analyticsDaily.event)
    .orderBy(desc(sql`sum(${schema.analyticsDaily.count})`));
  return rows.map((r) => ({ event: r.event, last7: Number(r.last7), last30: Number(r.last30), days: Number(r.days) }));
}
