import "server-only";
import { assess, DEFAULT_RULES, isUnchecked, NO_NEEDS, type AssessmentStatus, type HealthNeeds, type RulesConfig } from "@nutrilens/rules";
import { and, desc, eq, inArray, isNull, schema, sql, withSystem, withUser, type Db } from "@nutrilens/db";
import type { CatalogueProduct, ResultSnapshot } from "@/lib/catalogue-types";
import { getProduct } from "./catalogue";
import { config } from "./config";
import { decrypt } from "./crypto";
import { getDb } from "./db";
import { enqueue, registerJob } from "./jobs";
import { notify } from "./notifications";
import { audit } from "./ops";
import { loadPublishedRules } from "./rules-store";
import { readStoredNeeds, UNREADABLE_NEEDS } from "./validate";

/**
 * Nightly re-assessment and safety alerts (H15).
 *
 * Who: everyone with a saved product, or a product they logged as eaten in the last 30 days.
 * When: every night, and straight away when rules are published or a product version goes live.
 * What: re-assess with the person's current needs and the live rules. If the result is now
 * Caution or Not suitable and their most recent stored result was less strict, they get a
 * safety alert (once per product version + rules version). The alert never names the
 * allergy, condition or ingredient: only "a product you saved has a new result".
 *
 * Work is done in batches of users; each batch queues the next, so no job runs for long.
 */

const BATCH_USERS = 100;
const MAX_PRODUCTS_PER_USER = 500;
const RECENT_DAYS = 30;

export const SAFETY_TITLE = "A product you saved has a new result for you";
export const SAFETY_BODY =
  "Something changed in our product data or rules, so a product you saved or ate recently has a new result. Open it to see why.";

const SEVERITY: Record<AssessmentStatus, number> = { scored: 0, insufficient: 0, not_assessed: 0, caution: 1, not_suitable: 2 };

/**
 * A result for alerting: its status, and whether the allergy checks couldn't run (`unchecked`:
 * no ingredient list, or one we can't read, for someone with allergies or avoid words).
 */
export type AlertState = AssessmentStatus | { status: AssessmentStatus; unchecked?: boolean };

function severity(s: AlertState | null): number {
  if (!s) return 0;
  if (typeof s === "string") return SEVERITY[s];
  // A product someone relied on that can no longer be checked for their allergies is as
  // serious as a Caution (audit M7): it used to be silent, like any "Not enough data".
  return Math.max(SEVERITY[s.status], s.unchecked ? 1 : 0);
}

/** True when moving from `before` (null = no stored result) to `after` deserves a safety alert. */
export function isNewWarning(before: AlertState | null, after: AlertState): boolean {
  const a = severity(after);
  return a >= 1 && a > severity(before);
}

export interface ReassessPayload {
  /** Only these products (a product change); all products when absent (rules change, nightly). */
  productIds?: string[] | null;
  /** Keyset cursor: continue with user ids after this one. */
  after?: string | null;
  /** Identifies the run, for job de-duplication of follow-up batches. */
  run?: string;
}

export interface BatchResult {
  users: number;
  checked: number;
  alerts: number;
  /** Cursor for the next batch, or null when done. */
  next: string | null;
}

// ---------------------------------------------------------------- system-side readers

/**
 * The person's health needs, decrypted exactly as dal.ts getMyNeeds does: only with active
 * consent, under row-level security scoped to that person. Never logged or returned to callers
 * outside this module's assessment.
 */
async function needsFor(db: Db, userId: string): Promise<HealthNeeds> {
  const row = await withUser(db, userId, async (tx) => {
    const [consent] = await tx
      .select({ id: schema.consents.id })
      .from(schema.consents)
      .where(and(eq(schema.consents.purpose, "health_data"), isNull(schema.consents.withdrawnAt)))
      .limit(1);
    if (!consent) return null;
    const [p] = await tx.select().from(schema.healthProfiles).limit(1);
    return p ?? null;
  });
  if (!row) return NO_NEEDS;
  try {
    return readStoredNeeds(JSON.parse(decrypt(row.dataEnc, config.dataKey, `health:${userId}`)));
  } catch {
    return UNREADABLE_NEEDS;
  }
}

/** Alert state of a stored scan snapshot (same decryption as dal.ts openSnapshot). */
function storedStatus(userId: string, enc: string | null): Exclude<AlertState, string> | null {
  if (!enc) return null;
  try {
    const snap = JSON.parse(decrypt(enc, config.dataKey, `scan:${userId}`)) as ResultSnapshot;
    return snap.v === 1 ? { status: snap.assessment.status, unchecked: isUnchecked(snap.assessment) } : null;
  } catch {
    return null;
  }
}

type Rows<T> = { rows: T[] };

function productFilter(productIds: string[] | null | undefined) {
  if (!productIds) return sql``;
  return sql` AND product_id IN (${sql.join(productIds.map((id) => sql`${id}`), sql`, `)})`;
}

/** The next batch of users with something to re-check, and their products. */
async function candidates(db: Db, productIds: string[] | null | undefined, after: string | null, limit: number) {
  const since = new Date(Date.now() - RECENT_DAYS * 86_400_000).toISOString();
  const cursor = after ? sql` AND user_id > ${after}::uuid` : sql``;
  const pf = productFilter(productIds);
  return withSystem(db, async (tx) => {
    const users = (await tx.execute(sql`
      SELECT DISTINCT user_id FROM (
        SELECT user_id, product_id FROM saved_products
        UNION
        SELECT user_id, product_id FROM consumption_logs WHERE eaten_at > ${since}::timestamptz
      ) t WHERE true${pf}${cursor}
      ORDER BY user_id LIMIT ${limit}`)) as unknown as Rows<{ user_id: string }>;
    const ids = users.rows.map((r) => r.user_id);
    if (!ids.length) return [];
    const inUsers = sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);
    const pairs = (await tx.execute(sql`
      SELECT user_id, product_id FROM saved_products WHERE user_id IN (${inUsers})${pf}
      UNION
      SELECT user_id, product_id FROM consumption_logs WHERE user_id IN (${inUsers}) AND eaten_at > ${since}::timestamptz${pf}`)) as unknown as Rows<{
      user_id: string;
      product_id: string;
    }>;
    const byUser = new Map<string, string[]>(ids.map((id) => [id, []]));
    for (const p of pairs.rows) {
      const list = byUser.get(p.user_id);
      if (list && list.length < MAX_PRODUCTS_PER_USER) list.push(p.product_id);
    }
    return [...byUser.entries()];
  });
}

/** Most recent stored result per product, and whether we already alerted since then. */
async function history(db: Db, userId: string, productIds: string[]) {
  return withSystem(db, async (tx) => {
    const scans = await tx
      .select({ productId: schema.scans.productId, enc: schema.scans.resultEnc, at: schema.scans.createdAt })
      .from(schema.scans)
      .where(and(eq(schema.scans.userId, userId), inArray(schema.scans.productId, productIds)))
      .orderBy(desc(schema.scans.createdAt));
    const alerts = await tx
      .select({ key: schema.notifications.dedupeKey, at: schema.notifications.createdAt })
      .from(schema.notifications)
      .where(and(eq(schema.notifications.userId, userId), eq(schema.notifications.kind, "safety_alert")))
      .orderBy(desc(schema.notifications.createdAt))
      .limit(1000);
    const latest = new Map<string, { state: Exclude<AlertState, string> | null; at: Date }>();
    for (const s of scans) if (!latest.has(s.productId)) latest.set(s.productId, { state: storedStatus(userId, s.enc), at: s.at });
    // The severity is the key's last part since 2026.11.8; older keys count as a Caution alert.
    const lastAlert = new Map<string, { at: Date; severity: number }>();
    for (const a of alerts) {
      const m = /^safety:([^:]+):(?:.*:s([12])$)?/.exec(a.key ?? "");
      const pid = m?.[1];
      if (pid && !lastAlert.has(pid)) lastAlert.set(pid, { at: a.at, severity: Number(m?.[2] ?? 1) });
    }
    return { latest, lastAlert };
  });
}

// ---------------------------------------------------------------- the batch

/** Re-checks one batch of users. Exported for tests; the job handler below chains batches. */
export async function reassessBatch(payload: ReassessPayload, opts: { rules?: RulesConfig; limit?: number } = {}): Promise<BatchResult> {
  const db = await getDb();
  const rules = opts.rules ?? (await loadPublishedRules());
  const limit = opts.limit ?? BATCH_USERS;
  const productIds = payload.productIds?.filter((id) => /^[a-zA-Z0-9-]{2,80}$/.test(id)).slice(0, 500) ?? null;
  if (productIds && !productIds.length) return { users: 0, checked: 0, alerts: 0, next: null };
  const after = payload.after && /^[0-9a-f-]{36}$/i.test(payload.after) ? payload.after : null;

  const batch = await candidates(db, productIds, after, limit);
  const products = new Map<string, CatalogueProduct | null>();
  const productFor = async (id: string) => {
    if (!products.has(id)) products.set(id, await getProduct(id));
    return products.get(id) ?? null;
  };

  let checked = 0;
  let alerts = 0;
  for (const [userId, ids] of batch) {
    if (!ids.length) continue;
    const needs = await needsFor(db, userId);
    const { latest, lastAlert } = await history(db, userId, ids);
    for (const pid of ids) {
      const product = await productFor(pid);
      if (!product) continue;
      checked++;
      const a = assess(product, needs, rules);
      const before = latest.get(pid);
      const now: AlertState = { status: a.status, unchecked: isUnchecked(a) };
      if (!isNewWarning(before?.state ?? null, now)) continue;
      // Already told since they last looked at it (e.g. an unrelated rules change since), unless
      // it has got worse since that alert: Caution then, Not suitable now (re-audit H2).
      const told = lastAlert.get(product.id);
      if (told && (!before || told.at > before.at) && told.severity >= severity(now)) continue;
      const created = await notify(userId, {
        kind: "safety_alert",
        title: SAFETY_TITLE,
        body: SAFETY_BODY,
        href: `/result/${encodeURIComponent(product.id)}`,
        // Engine version and severity too: a deploy under the same published rules version, or a
        // Caution that becomes Not suitable, is a new alert.
        dedupeKey: `safety:${product.id}:${product.versionId}:${rules.version}+${DEFAULT_RULES.version}:s${severity(now)}`,
      });
      if (created) alerts++;
    }
  }
  const next = batch.length === limit ? batch[batch.length - 1]![0] : null;
  return { users: batch.length, checked, alerts, next };
}

/** Runs every batch in-process (tests, or a one-off from a script). */
export async function reassessAll(payload: Omit<ReassessPayload, "after"> = {}, opts: { rules?: RulesConfig; limit?: number } = {}) {
  const total = { users: 0, checked: 0, alerts: 0 };
  let after: string | null = null;
  for (let i = 0; i < 10_000; i++) {
    const r = await reassessBatch({ ...payload, after }, opts);
    total.users += r.users;
    total.checked += r.checked;
    total.alerts += r.alerts;
    if (!r.next) break;
    after = r.next;
  }
  return total;
}

// ---------------------------------------------------------------- jobs

const JOB = "reassess.batch";

async function runJob(payload: Record<string, unknown>) {
  const p: ReassessPayload = {
    productIds: Array.isArray(payload.productIds) ? payload.productIds.filter((x): x is string => typeof x === "string") : null,
    after: typeof payload.after === "string" ? payload.after : null,
    run: typeof payload.run === "string" ? payload.run.slice(0, 120) : "run",
  };
  const r = await reassessBatch(p);
  if (r.next) await enqueue(JOB, { ...p, after: r.next }, `reassess:${p.run}:${r.next}`);
  // Counts only: never who, or which product.
  if (r.alerts) await audit("reassess.alerts_sent", { target: `reassess:${p.run}`, metadata: { users: r.users, checked: r.checked, alerts: r.alerts } });
}

/** Queues a re-check now (rules published, product version live). */
export async function queueReassess(opts: { reason: "rules" | "product" | "nightly"; productIds?: string[]; key: string }) {
  const run = opts.key.slice(0, 120);
  await enqueue(JOB, { productIds: opts.productIds ?? null, after: null, run }, `reassess:${run}:start`);
}

/** The nightly run (registered with registerDaily in worker.ts): first batch now, the rest chained. */
export async function runNightlyReassess(day: string) {
  await runJob({ productIds: null, after: null, run: `nightly:${day.slice(0, 10)}` });
}

registerJob(JOB, runJob);

