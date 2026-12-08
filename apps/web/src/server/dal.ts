import "server-only";
import { DEFAULT_RULES, NO_NEEDS, type HealthNeeds } from "@nutrilens/rules";
import { and, desc, eq, inArray, isNull, lt, or, schema, sql, withUser, type ConsentPurpose, type ScanMethod } from "@nutrilens/db";
import type { ResultSnapshot } from "@/lib/catalogue-types";
import { existingProductIds, getProduct } from "./catalogue";
import { countDemand } from "./coverage";
import { config } from "./config";
import { decrypt, encrypt } from "./crypto";
import { getDb } from "./db";
import { audit, rateLimit } from "./ops";
import { deleteRecEvents, logFollowUp, logShown, openFeatures, recConsentActive, recentHistory, REC_CONSENT, shouldShuffle, shuffleOptions } from "./rec-events";
import { rankerModeFor } from "./recommender";
import { buildResult, buildResultDetailed, hashFor } from "./results";
import { getActiveRules } from "./rules-store";
import { endSession, revokeAllSessions, type Session } from "./session";
import { openSnapshot, PRODUCT_ID_RE, sealSnapshot, UUID_RE } from "./snapshots";
import { storage } from "./storage";
import { parseGuestHistory, parseNeedsForSave, readStoredNeeds, UNREADABLE_NEEDS } from "./validate";

export { scansToCsv } from "@/lib/csv";
/** Sign-in settings on the profile page (UX audit 2026-11-28): see ./account-settings.ts. */
export { accountSecurity } from "./account-settings";
/** Consumption log (F13) and insights (F14): see ./log.ts. */
export {
  createLog,
  deleteLog,
  getMyLog,
  listLogsForScan,
  listMyLogs,
  logProduct,
  myLogCsv,
  parseLogForm,
  parseLogJson,
  parseLogUpdate,
  toLocalInput,
  totalsFor,
  updateLog,
  type LogEntry,
  type LogTotals,
} from "./log";

/**
 * Data-access layer: the only module pages use for user data (loophole W9).
 *
 * 1. Every function takes the `Session`; the user id never comes from the URL or body.
 * 2. Personal tables (consents, health_profiles, scans) are queried inside `withUser`,
 *    so Postgres row-level security applies as a second layer.
 * 3. Someone else's record → null → 404, never "forbidden".
 * 4. Health needs are encrypted at rest (AES-256-GCM, bound to the user id).
 */

// ---------------------------------------------------------------- catalogue (public)

export { getProduct, getProductById, searchProducts, categoryProducts, listCategories, lookupBarcode } from "./catalogue";

// ---------------------------------------------------------------- account

export interface Me {
  id: string;
  email: string | null;
  phone: string | null;
  role: "user" | "reviewer" | "admin";
  ageConfirmed: boolean;
  onboarded: boolean;
  mfaEnabled: boolean;
  consent: { active: boolean; policyVersion: string | null; grantedAt: Date | null };
  /** The separate opt-in to recommendation events ("Use my activity to improve recommendations"). */
  recConsent: boolean;
}

export async function getMe(session: Session): Promise<Me | null> {
  const db = await getDb();
  const [u] = await db.select().from(schema.users).where(eq(schema.users.id, session.userId)).limit(1);
  if (!u) return null;
  const consent = await activeConsent(session);
  return {
    id: u.id,
    email: u.email,
    phone: u.phone,
    role: u.role,
    ageConfirmed: !!u.ageConfirmedAt,
    onboarded: !!u.onboardedAt,
    mfaEnabled: !!u.mfaEnabledAt,
    consent: { active: !!consent, policyVersion: consent?.policyVersion ?? null, grantedAt: consent?.grantedAt ?? null },
    recConsent: !!(await activeConsent(session, REC_CONSENT)),
  };
}

export async function confirmAge(session: Session): Promise<void> {
  const db = await getDb();
  await db.update(schema.users).set({ ageConfirmedAt: new Date() }).where(and(eq(schema.users.id, session.userId), isNull(schema.users.ageConfirmedAt)));
  await audit("account.age_confirmed", { actorId: session.userId });
}

/** Onboarding can only finish after the 18+ confirmation (loophole P5). */
export async function finishOnboarding(session: Session): Promise<boolean> {
  const db = await getDb();
  const rows = await db
    .update(schema.users)
    .set({ onboardedAt: new Date() })
    .where(and(eq(schema.users.id, session.userId), isNull(schema.users.onboardedAt)))
    .returning({ age: schema.users.ageConfirmedAt });
  if (rows[0] && !rows[0].age) {
    await db.update(schema.users).set({ onboardedAt: null }).where(eq(schema.users.id, session.userId));
    return false;
  }
  return true;
}

// ---------------------------------------------------------------- consent (NDPA)

async function activeConsent(session: Session, purpose: ConsentPurpose = "health_data") {
  const db = await getDb();
  const [c] = await withUser(db, session.userId, (tx) =>
    tx
      .select()
      .from(schema.consents)
      .where(and(eq(schema.consents.purpose, purpose), isNull(schema.consents.withdrawnAt)))
      .orderBy(desc(schema.consents.grantedAt))
      .limit(1),
  );
  return c ?? null;
}

/**
 * One writer at a time per person for consent, the health profile and the results stored from
 * it (finding S-04): taken inside the transaction that checks and writes, released at its end.
 */
const HEALTH_LOCK = "health:";

async function ageConfirmed(session: Session): Promise<boolean> {
  const db = await getDb();
  const [u] = await db.select({ age: schema.users.ageConfirmedAt }).from(schema.users).where(eq(schema.users.id, session.userId)).limit(1);
  return !!u?.age;
}

/**
 * False when the 18+ confirmation is missing (finding S-08): no consent is recorded then.
 * `purpose`: "health_data" (the health profile) or "recommendation_training" (recommendation
 * events, rec-events.ts). They are separate: neither is implied by the other.
 */
export async function grantConsent(session: Session, purpose: ConsentPurpose = "health_data"): Promise<boolean> {
  if (!(await ageConfirmed(session))) return false;
  if (await activeConsent(session, purpose)) return true;
  const db = await getDb();
  await withUser(db, session.userId, (tx) =>
    tx.insert(schema.consents).values({ userId: session.userId, purpose, policyVersion: config.consentPolicyVersion }),
  );
  await audit("consent.granted", { actorId: session.userId, metadata: { purpose, policyVersion: config.consentPolicyVersion } });
  return true;
}

/**
 * Withdrawing the health consent deletes the health profile immediately (loophole P2), and the
 * person's recommendation events with it: their feature snapshots hold which conditions were
 * declared, and health data includes what was derived from it (finding F-01).
 * Withdrawing the recommendation consent deletes the recommendation events and nothing else.
 */
export async function withdrawConsent(session: Session, purpose: ConsentPurpose = "health_data"): Promise<void> {
  const db = await getDb();
  if (purpose === REC_CONSENT) {
    const deleted = await withUser(db, session.userId, async (tx) => {
      await tx.update(schema.consents).set({ withdrawnAt: new Date() }).where(and(eq(schema.consents.purpose, REC_CONSENT), isNull(schema.consents.withdrawnAt)));
      return deleteRecEvents(tx);
    });
    await audit("consent.withdrawn", { actorId: session.userId, metadata: { purpose, eventsDeleted: deleted } });
    return;
  }
  const eventsDeleted = await withUser(db, session.userId, async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${HEALTH_LOCK + session.userId}))`);
    await tx.update(schema.consents).set({ withdrawnAt: new Date() }).where(and(eq(schema.consents.purpose, "health_data"), isNull(schema.consents.withdrawnAt)));
    await tx.delete(schema.healthProfiles);
    return deleteRecEvents(tx);
  });
  const rewritten = await depersonaliseResults(session);
  await audit("consent.withdrawn", { actorId: session.userId, metadata: { purpose, resultsRewritten: rewritten, eventsDeleted } });
}

/**
 * Finding F-01 / loophole P3: health data includes what was derived from it. Stored results
 * (allergen hits, "conflicts with your needs") are re-stored as general results, so History
 * and the consumption log keep working without anything personal. Safety alerts exist only
 * because a product conflicted with the person's needs, so they go too.
 * Call this after the health profile is deleted, so scans made meanwhile are general already.
 */
async function depersonaliseResults(session: Session): Promise<number> {
  const db = await getDb();
  const rows = await withUser(db, session.userId, (tx) =>
    tx.select({ id: schema.scans.id, resultEnc: schema.scans.resultEnc }).from(schema.scans),
  );
  const generalHash = hashFor(session.userId, NO_NEEDS);
  const updates: { id: string; resultEnc: string | null; rulesVersion: string | null }[] = [];
  for (const r of rows) {
    const old = openSnapshot(session.userId, r.resultEnc);
    if (!old) {
      // Unreadable: nothing anyone can show, so don't keep it.
      if (r.resultEnc) updates.push({ id: r.id, resultEnc: null, rulesVersion: null });
      continue;
    }
    // Same product data as at the time; the assessment is the general one.
    const general = await buildResult(old.product, NO_NEEDS, session.userId, old.method);
    const snap: ResultSnapshot = { ...general, createdAt: old.createdAt };
    updates.push({ id: r.id, resultEnc: sealSnapshot(session.userId, snap), rulesVersion: snap.assessment.rulesVersion });
  }
  await withUser(db, session.userId, async (tx) => {
    for (const u of updates) {
      await tx
        .update(schema.scans)
        .set({ resultEnc: u.resultEnc, profileHash: u.resultEnc ? generalHash : null, ...(u.rulesVersion ? { rulesVersion: u.rulesVersion } : {}) })
        .where(eq(schema.scans.id, u.id));
    }
    // Scans whose result was already general only need the hash cleared of the old profile.
    await tx.update(schema.scans).set({ profileHash: generalHash }).where(sql`${schema.scans.profileHash} IS NOT NULL AND ${schema.scans.profileHash} <> ${generalHash}`);
    await tx.delete(schema.notifications).where(eq(schema.notifications.kind, "safety_alert"));
  });
  return updates.length;
}

// ---------------------------------------------------------------- health needs

/** The user's needs, or NO_NEEDS (general ratings) without active consent. */
export async function getMyNeeds(session: Session): Promise<HealthNeeds> {
  if (!(await activeConsent(session))) return NO_NEEDS;
  const db = await getDb();
  const [row] = await withUser(db, session.userId, (tx) => tx.select().from(schema.healthProfiles).limit(1));
  if (!row) return NO_NEEDS;
  try {
    return readStoredNeeds(JSON.parse(decrypt(row.dataEnc, config.dataKey, `health:${session.userId}`)));
  } catch {
    // A profile exists but can't be decrypted: never fall back to "no needs" (re-audit H1).
    return UNREADABLE_NEEDS;
  }
}

export type SaveNeedsResult = "saved" | "no_consent" | "invalid" | "conflict";

export async function saveMyNeeds(session: Session, input: unknown): Promise<SaveNeedsResult> {
  // "conflict": more than one of type 1, type 2 and prediabetes (UX audit 2026-11-28).
  const needs = parseNeedsForSave(input);
  if (needs === "invalid" || needs === "conflict") return needs;
  if (!(await ageConfirmed(session))) return "no_consent";
  const db = await getDb();
  const dataEnc = encrypt(JSON.stringify(needs), config.dataKey, `health:${session.userId}`);
  // Consent is checked in the same transaction as the write, under the per-person lock: a save
  // that started before a withdrawal can't land after it (finding S-04).
  const saved = await withUser(db, session.userId, async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${HEALTH_LOCK + session.userId}))`);
    const [consent] = await tx
      .select({ id: schema.consents.id })
      .from(schema.consents)
      .where(and(eq(schema.consents.purpose, "health_data"), isNull(schema.consents.withdrawnAt)))
      .limit(1);
    if (!consent) return false;
    await tx
      .insert(schema.healthProfiles)
      .values({ userId: session.userId, dataEnc })
      .onConflictDoUpdate({ target: schema.healthProfiles.userId, set: { dataEnc, updatedAt: new Date() } });
    return true;
  });
  if (!saved) return "no_consent";
  // Log that it changed, never what it contains (loophole P8).
  await audit("health.updated", { actorId: session.userId });
  return "saved";
}

export async function deleteMyHealthData(session: Session): Promise<void> {
  const db = await getDb();
  await withUser(db, session.userId, async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${HEALTH_LOCK + session.userId}))`);
    await tx.delete(schema.healthProfiles);
    // Derived from the profile too (their feature snapshots name the declared conditions).
    await deleteRecEvents(tx);
  });
  const rewritten = await depersonaliseResults(session);
  await audit("health.deleted", { actorId: session.userId, metadata: { resultsRewritten: rewritten } });
}

// ---------------------------------------------------------------- scans (F8, F15)

export type CreateScanResult = { scanId: string } | "not_found" | "rate_limited";

/**
 * A scan, search pick or re-check: assesses the product for this person now and stores the
 * result as an encrypted snapshot, so History can reopen it exactly as it was (F15).
 */
export async function createScan(session: Session, productId: string, method: ScanMethod): Promise<CreateScanResult> {
  const product = await getProduct(productId);
  if (!product) return "not_found";
  if (!(await rateLimit(`scan:${session.userId}`, 300, 3600))) return "rate_limited";
  const needs = await getMyNeeds(session);
  // Recommendation events (rec-events.ts): only with the separate opt-in, and only for a result
  // the person is about to look at (a guest-history merge isn't one).
  const recOptIn = method !== "guest_merge" && (await recConsentActive(session.userId));
  const history = rankerModeFor(session.userId) === "ml" ? await recentHistory(session.userId).catch(() => []) : [];
  const detailed = await buildResultDetailed(product, needs, session.userId, method, { history, features: recOptIn });
  // One impression in ten shows its first options in a random order, to measure how much the
  // position itself decides what gets tapped. After the result cache, so it is per view; every
  // option shown is one the rules engine allowed, whatever the order.
  const mixed = recOptIn && shouldShuffle() ? shuffleOptions(detailed.snapshot) : { snapshot: detailed.snapshot, changed: false };
  const personal = mixed.snapshot;
  const db = await getDb();
  const store = (snap: ResultSnapshot, mustHaveProfile: boolean) =>
    withUser(db, session.userId, async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${HEALTH_LOCK + session.userId}))`);
      // The profile was deleted (or consent withdrawn) after the needs were read: a personal
      // result must not be stored after it (finding S-04).
      if (mustHaveProfile) {
        const [hp] = await tx.select({ id: schema.healthProfiles.userId }).from(schema.healthProfiles).limit(1);
        if (!hp) return null;
      }
      const [row] = await tx
        .insert(schema.scans)
        .values({
          userId: session.userId,
          productId: product.id,
          productVersionId: product.versionId,
          rulesVersion: snap.assessment.rulesVersion,
          method,
          source: method === "guest_merge" ? "guest_merge" : "app",
          profileHash: snap.profileHash,
          resultEnc: sealSnapshot(session.userId, snap),
        })
        .returning({ id: schema.scans.id });
      return row ?? null;
    });
  const stored = await store(personal, personal.assessment.personal);
  const row = stored ?? (await store(await buildResult(product, NO_NEEDS, session.userId, method), false));
  // What was shown, written after the response. The scan id is the impression id.
  if (stored && recOptIn) logShown(session.userId, { scanId: stored.id, snapshot: personal, features: detailed.features, shuffled: mixed.changed });
  // Demand for the coverage report (fix plan P1-04): a count per product, nothing about the person.
  void countDemand(product.id);
  return { scanId: row!.id };
}

export interface ScanSummary {
  id: string;
  productId: string;
  name: string;
  brand: string | null;
  method: ScanMethod;
  label: string | null;
  createdAt: Date;
  /**
   * The stored result was worked out with an older profile or older rules, so a result opened
   * today can differ (fix plan P4-01: History said 33% while the result page said 40%).
   */
  outdated: boolean;
  /** The product is no longer in NutriLens (Retest 4 C7: shown in the list, not only when opened). */
  removed: boolean;
}

/** Barcode scans and typed barcodes, apart from products opened from search or viewed (P4-04). */
export const SCAN_METHODS: readonly ScanMethod[] = ["scan", "photo", "manual", "recheck"];
export const VIEW_METHODS: readonly ScanMethod[] = ["search", "view", "guest_merge"];

export async function listMyScans(session: Session, limit = 20): Promise<ScanSummary[]> {
  return (await listMyScansPage(session, { limit })).items;
}

/**
 * Cursor for History pages: "<epoch ms>_<scan id>" of the last item shown. Timestamps are
 * compared at millisecond precision (Postgres keeps microseconds; JavaScript dates don't), with
 * the id as tie-breaker, so no scan is skipped or shown twice between pages.
 */
export function parseScanCursor(input: unknown): { ms: number; id: string } | null {
  if (typeof input !== "string") return null;
  const m = /^(\d{1,15})_([0-9a-f-]{36})$/i.exec(input);
  if (!m || !UUID_RE.test(m[2]!)) return null;
  return { ms: Number(m[1]), id: m[2]!.toLowerCase() };
}

export async function listMyScansPage(
  session: Session,
  opts: { limit?: number; before?: string; kind?: "scans" | "views" } = {},
): Promise<{ items: ScanSummary[]; next: string | null }> {
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
  const cursor = parseScanCursor(opts.before);
  const db = await getDb();
  // Whole milliseconds since 1970 (extract returns an exact numeric).
  const ms = sql`floor(extract(epoch from ${schema.scans.createdAt}) * 1000)::bigint`;
  const rows = await withUser(db, session.userId, (tx) => {
    const q = tx.select({ scan: schema.scans, ms: sql<string>`(${ms})::text` }).from(schema.scans);
    const page = cursor
      ? or(sql`${ms} < ${cursor.ms}::bigint`, and(sql`${ms} = ${cursor.ms}::bigint`, lt(schema.scans.id, cursor.id)))
      : undefined;
    const methods = opts.kind === "scans" ? SCAN_METHODS : opts.kind === "views" ? VIEW_METHODS : null;
    const where = and(page, methods ? inArray(schema.scans.method, [...methods]) : undefined);
    return (where ? q.where(where) : q).orderBy(desc(ms), desc(schema.scans.id)).limit(limit + 1);
  });
  const page = rows.slice(0, limit);
  const [needs, rules] = await Promise.all([getMyNeeds(session), getActiveRules()]);
  const nowHash = hashFor(session.userId, needs);
  const listed = await existingProductIds([...new Set(page.map(({ scan }) => scan.productId))]);
  const items = await Promise.all(
    page.map(async ({ scan: r }) => {
      const snap = openSnapshot(session.userId, r.resultEnc);
      const live = snap ? null : await getProduct(r.productId);
      const name = snap?.product.name ?? live?.name ?? "This product is no longer in NutriLens";
      const brand = snap?.product.brand ?? live?.brand ?? null;
      const outdated =
        (!!r.profileHash && r.profileHash !== nowHash) ||
        (!!r.rulesVersion && r.rulesVersion !== rules.version) ||
        (!!snap && (snap.assessment.engineVersion ?? null) !== DEFAULT_RULES.version);
      const removed = !listed.has(r.productId);
      return { id: r.id, productId: r.productId, name, brand, method: r.method, label: snap ? labelOf(snap) : null, createdAt: r.createdAt, outdated, removed };
    }),
  );
  const last = rows.length > limit ? page[page.length - 1] : undefined;
  return { items, next: last ? `${last.ms}_${last.scan.id}` : null };
}

function labelOf(s: ResultSnapshot): string {
  const a = s.assessment;
  if (a.status === "not_suitable") return "Not suitable";
  if (a.underReview && a.status === "insufficient") return "Data under review";
  if (a.status === "insufficient") return "Not enough data";
  if (a.status === "not_assessed") return "Not rated";
  if (a.status === "caution") return "Caution";
  return `${a.score}% match`;
}

export interface MyScan {
  id: string;
  productId: string;
  method: ScanMethod;
  createdAt: Date;
  snapshot: ResultSnapshot | null;
  /** What changed since (H16): the product data, the rules, or the person's needs. */
  changed: { product: boolean; rules: boolean; profile: boolean };
  /** The product is no longer in the catalogue (clean-up of 2026-11-26): no Re-check, no Save. */
  removed: boolean;
}

export async function getMyScan(session: Session, scanId: string): Promise<MyScan | null> {
  if (!UUID_RE.test(scanId)) return null;
  const db = await getDb();
  const [row] = await withUser(db, session.userId, (tx) => tx.select().from(schema.scans).where(eq(schema.scans.id, scanId)).limit(1));
  if (!row) return null;
  const snapshot = openSnapshot(session.userId, row.resultEnc);
  const [current, needs, rules] = await Promise.all([getProduct(row.productId), getMyNeeds(session), getActiveRules()]);
  return {
    id: row.id,
    productId: row.productId,
    method: row.method,
    createdAt: row.createdAt,
    snapshot,
    changed: {
      product: !!current && !!row.productVersionId && current.versionId !== row.productVersionId,
      // The engine code counts too: a published rules version keeps its number across deploys.
      rules: (!!row.rulesVersion && row.rulesVersion !== rules.version) || (snapshot?.assessment?.engineVersion ?? null) !== DEFAULT_RULES.version,
      profile: !!row.profileHash && row.profileHash !== hashFor(session.userId, needs),
    },
    removed: !current,
  };
}

/** A live (not stored) result, e.g. for "See your match" from a public page. */
export async function liveResult(session: Session, productId: string): Promise<ResultSnapshot | null> {
  const product = await getProduct(productId);
  if (!product) return null;
  return buildResult(product, await getMyNeeds(session), session.userId, "view");
}

// ---------------------------------------------------------------- recommendation events (rec-events.ts)

/** True when this person opted in to "Use my activity to improve recommendations". */
export async function myRecConsent(session: Session): Promise<boolean> {
  return recConsentActive(session.userId);
}

/**
 * Notes that the person opened ("tapped") or compared an option they were shown. Written after
 * the response; nothing is stored without the opt-in or when the impression isn't their own.
 */
export function recordOptionEvent(session: Session, event: "tapped" | "compared", candidateId: string, impressionId: string): void {
  if (!UUID_RE.test(impressionId) || !PRODUCT_ID_RE.test(candidateId)) return;
  logFollowUp(session.userId, event, candidateId, impressionId);
}

// ---------------------------------------------------------------- saved products (F15)

export type SaveResult = { productId: string; saved: boolean } | "not_found" | "rate_limited";

/** Save or unsave a product. Saving needs a visible product (merged ids save the target). */
export async function setSaved(session: Session, productId: string, saved: boolean): Promise<SaveResult> {
  if (!PRODUCT_ID_RE.test(productId)) return "not_found";
  if (!(await rateLimit(`saved:${session.userId}`, 200, 3600))) return "rate_limited";
  const db = await getDb();
  if (!saved) {
    await withUser(db, session.userId, (tx) => tx.delete(schema.savedProducts).where(eq(schema.savedProducts.productId, productId)));
    return { productId, saved: false };
  }
  const product = await getProduct(productId);
  if (!product) return "not_found";
  await withUser(db, session.userId, (tx) =>
    tx.insert(schema.savedProducts).values({ userId: session.userId, productId: product.id }).onConflictDoNothing(),
  );
  // If it was offered to them as an option in the last 30 days (and they opted in), note the save.
  logFollowUp(session.userId, "saved", product.id);
  return { productId: product.id, saved: true };
}

export async function isSaved(session: Session, productId: string): Promise<boolean> {
  if (!PRODUCT_ID_RE.test(productId)) return false;
  const db = await getDb();
  const rows = await withUser(db, session.userId, (tx) =>
    tx.select({ id: schema.savedProducts.productId }).from(schema.savedProducts).where(eq(schema.savedProducts.productId, productId)).limit(1),
  );
  return rows.length > 0;
}

export interface SavedItem {
  productId: string;
  name: string;
  brand: string | null;
  /** False when the product was removed from the catalogue since. */
  listed: boolean;
  savedAt: Date;
  /** The most recent stored result for it, if any. */
  lastScanId: string | null;
}

export async function listMySaved(session: Session, limit = 100): Promise<SavedItem[]> {
  const db = await getDb();
  const rows = await withUser(db, session.userId, (tx) =>
    tx.select().from(schema.savedProducts).orderBy(desc(schema.savedProducts.createdAt)).limit(Math.min(limit, 500)),
  );
  if (!rows.length) return [];
  const ids = rows.map((r) => r.productId);
  const scans = await withUser(db, session.userId, (tx) =>
    tx
      .select({ id: schema.scans.id, productId: schema.scans.productId })
      .from(schema.scans)
      .where(inArray(schema.scans.productId, ids))
      .orderBy(desc(schema.scans.createdAt))
      .limit(2000),
  );
  const lastScan = new Map<string, string>();
  for (const s of scans) if (!lastScan.has(s.productId)) lastScan.set(s.productId, s.id);
  return Promise.all(
    rows.map(async (r) => {
      // One product that can't be read (merged, edited mid-request, a failed query) must not
      // break the whole Saved list (Retest 1 N9): it shows as no longer listed, and is logged.
      const p = await getProduct(r.productId).catch((e: unknown) => {
        console.error("listMySaved: product read failed", r.productId, e instanceof Error ? e.message : e);
        return null;
      });
      return {
        productId: r.productId,
        name: p?.name ?? "This product is no longer in NutriLens",
        brand: p?.brand ?? null,
        listed: !!p,
        savedAt: r.createdAt,
        lastScanId: lastScan.get(r.productId) ?? null,
      };
    }),
  );
}

/**
 * Guest history kept in the browser, added to the account once (loophole B6/W5). Idempotent
 * (fix plan P4-02: every guest view appeared twice): one request at a time per person, and a
 * product merged in the last hour isn't merged again, so a repeated or concurrent request
 * (React running an effect twice, two tabs) adds nothing.
 */
const merging = new Set<string>();
export async function mergeGuestHistory(session: Session, input: unknown): Promise<number> {
  if (merging.has(session.userId)) return 0;
  merging.add(session.userId);
  try {
    return await mergeGuestHistoryOnce(session, input);
  } finally {
    merging.delete(session.userId);
  }
}

async function mergeGuestHistoryOnce(session: Session, input: unknown): Promise<number> {
  const candidates = parseGuestHistory(input);
  const known = await existingProductIds(candidates);
  const db = await getDb();
  const recent = new Set(
    (
      await withUser(db, session.userId, (tx) =>
        tx
          .select({ productId: schema.scans.productId })
          .from(schema.scans)
          .where(and(eq(schema.scans.method, "guest_merge"), sql`${schema.scans.createdAt} > now() - interval '1 hour'`)),
      )
    ).map((r) => r.productId),
  );
  const ids = candidates.filter((id) => known.has(id) && !recent.has(id));
  for (const id of [...ids].reverse()) await createScan(session, id, "guest_merge");
  if (ids.length) await audit("account.guest_merge", { actorId: session.userId, metadata: { count: ids.length } });
  return ids.length;
}

// ---------------------------------------------------------------- export + delete (NDPA rights)

export async function exportMyData(session: Session) {
  const me = await getMe(session);
  if (!me) return null;
  const db = await getDb();
  const [consents, scans, saved, logs, notifications, submissions, reports, recEvents] = await withUser(db, session.userId, async (tx) => [
    await tx.select().from(schema.consents).orderBy(schema.consents.grantedAt),
    await tx.select().from(schema.scans).orderBy(schema.scans.createdAt),
    await tx.select().from(schema.savedProducts).orderBy(schema.savedProducts.createdAt),
    await tx.select().from(schema.consumptionLogs).orderBy(schema.consumptionLogs.eatenAt),
    await tx.select().from(schema.notifications).orderBy(schema.notifications.createdAt),
    // Explicit owner filters: staff accounts must export only what they sent themselves.
    await tx.select().from(schema.submissions).where(eq(schema.submissions.userId, session.userId)).orderBy(schema.submissions.createdAt),
    await tx.select().from(schema.reports).where(eq(schema.reports.userId, session.userId)).orderBy(schema.reports.createdAt),
    await tx.select().from(schema.recEvents).where(eq(schema.recEvents.userId, session.userId)).orderBy(schema.recEvents.createdAt),
  ] as const);
  await audit("account.exported", { actorId: session.userId });
  return {
    exportedAt: new Date().toISOString(),
    account: { id: me.id, email: me.email, phone: me.phone, role: me.role, ageConfirmed: me.ageConfirmed },
    consents: consents.map((c) => ({ purpose: c.purpose, policyVersion: c.policyVersion, grantedAt: c.grantedAt, withdrawnAt: c.withdrawnAt })),
    healthNeeds: await getMyNeeds(session),
    scans: scans.map((s) => ({
      id: s.id,
      productId: s.productId,
      rulesVersion: s.rulesVersion,
      source: s.source,
      method: s.method,
      at: s.createdAt,
      result: openSnapshot(session.userId, s.resultEnc),
    })),
    savedProducts: saved.map((x) => ({ productId: x.productId, savedAt: x.createdAt })),
    // P9: what the person sent us. Reviewer ids and internal queue fields are left out.
    submissions: submissions.map((x) => ({
      id: x.id,
      barcode: x.barcode,
      status: x.status,
      fields: x.fields,
      reviewerMessage: x.reviewerMessage,
      productId: x.productId,
      createdAt: x.createdAt,
      updatedAt: x.updatedAt,
    })),
    reports: reports.map((x) => ({
      id: x.id,
      productId: x.productId,
      kind: x.kind,
      note: x.note,
      status: x.status,
      resolution: x.resolution,
      createdAt: x.createdAt,
    })),
    consumptionLog: logs.map((l) => ({
      id: l.id,
      scanId: l.scanId,
      productId: l.productId,
      productVersionId: l.productVersionId,
      quantity: l.quantity,
      eatenAt: l.eatenAt,
      sugarsG: l.sugarsG,
      saltG: l.saltG,
      energyKcal: l.energyKcal,
      carbsG: l.carbsG,
      fatG: l.fatG,
      saturatesG: l.saturatesG,
      missingValues: l.hasGaps,
      createdAt: l.createdAt,
      updatedAt: l.updatedAt,
    })),
    // What options they were shown and what they did (only with the recommendation opt-in).
    recommendationEvents: recEvents.map((e) => ({
      scanId: e.scanId,
      impressionId: e.impressionId,
      productId: e.productId,
      optionProductId: e.candidateId,
      position: e.position,
      event: e.event,
      orderedBy: e.ranker,
      shuffled: e.shuffled,
      features: openFeatures(session.userId, e.featuresEnc),
      at: e.createdAt,
    })),
    notifications: notifications.map((n) => ({
      kind: n.kind,
      title: n.title,
      body: n.body,
      href: n.href,
      readAt: n.readAt,
      at: n.createdAt,
    })),
  };
}

/** Deletes the account and everything attached (cascades), then ends the session. */
export async function deleteMyAccount(session: Session): Promise<void> {
  const db = await getDb();
  // The photo rows go with the account (cascade); the files in storage don't, so note them first.
  const photos = await withUser(db, session.userId, (tx) => tx.select({ key: schema.photos.storageKey }).from(schema.photos).where(eq(schema.photos.userId, session.userId)));
  const [me] = await db.select({ email: schema.users.email, phone: schema.users.phone }).from(schema.users).where(eq(schema.users.id, session.userId)).limit(1);
  await revokeAllSessions(session.userId);
  await db.delete(schema.users).where(eq(schema.users.id, session.userId));
  // Sign-up and phone-code tokens have no user id, and rate-limit keys hold the email or phone:
  // neither goes with the cascade (re-audit S2).
  for (const identifier of [me?.email, me?.phone]) {
    if (!identifier) continue;
    await db.delete(schema.authTokens).where(eq(schema.authTokens.identifier, identifier));
    await db.execute(sql`DELETE FROM rate_limits WHERE key LIKE ${"%:" + identifier.replace(/[\\%_]/g, "\\$&")}`);
  }
  for (const p of photos) await storage().delete(p.key).catch(() => {});
  await audit("account.deleted", { actorId: session.userId, target: `user:${session.userId}`, metadata: { photosDeleted: photos.length } });
  await endSession();
}
