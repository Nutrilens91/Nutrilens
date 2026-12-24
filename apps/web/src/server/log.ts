import "server-only";
import type { Product } from "@nutrilens/rules";
import { and, desc, eq, gte, inArray, isNull, schema, withUser } from "@nutrilens/db";
import type { CatalogueProduct } from "@/lib/catalogue-types";
import { clampQuantity, estimateFor, packUnit } from "@/lib/intake-view";
import { getProduct } from "./catalogue";
import { getDb } from "./db";
import { rateLimit } from "./ops";
import { logFollowUp } from "./rec-events";
import type { Session } from "./session";
import { openSnapshot, UUID_RE } from "./snapshots";

/**
 * Consumption log (F13) and insights (F14).
 *
 * - Every entry is tied to the scan it was logged from (B2): the scan id comes with the action,
 *   never "the first scan in the list".
 * - Estimates are computed here from the scan's stored product data and stored with the entry.
 *   Numbers sent by the client are never used.
 * - Each entry carries a client id, so a request replayed by the offline queue is stored once (W6).
 * - Everything runs under withUser (row-level security).
 */

// ---------------------------------------------------------------- input validation (pure)

/** How far in the future an "eaten at" time may be (clock skew), and how far back. */
export const FUTURE_SLACK_MS = 5 * 60 * 1000;
export const MAX_AGE_MS = 366 * 24 * 60 * 60 * 1000;

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;
/** `<input type="datetime-local">` value; read as Nigerian time (WAT, UTC+1, no daylight saving). */
const LOCAL_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;

/** undefined = not given; null = invalid or out of bounds. */
export function parseEatenAt(input: unknown, now = new Date()): Date | null | undefined {
  if (input === undefined || input === null || input === "") return undefined;
  if (typeof input !== "string" || input.length > 40) return null;
  let text = input;
  if (LOCAL_RE.test(text)) text = `${text.length === 16 ? `${text}:00` : text}+01:00`;
  else if (!ISO_RE.test(text)) return null;
  const d = new Date(text);
  if (Number.isNaN(d.getTime())) return null;
  if (d.getTime() > now.getTime() + FUTURE_SLACK_MS) return null;
  if (d.getTime() < now.getTime() - MAX_AGE_MS) return null;
  return d;
}

/** A datetime-local value (WAT) for a date, for prefilling edit forms. */
export function toLocalInput(d: Date): string {
  return new Date(d.getTime() + 60 * 60 * 1000).toISOString().slice(0, 16);
}

export type Amount = { grams: number } | { packs: number };

function parseNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && /^\s*\d{1,5}(\.\d{1,3})?\s*$/.test(v)) return Number(v);
  return null;
}

export interface NewLogInput {
  clientId: string;
  scanId: string;
  amount: Amount;
  eatenAt?: Date;
  /** One of the people the account shops for; the caller checks it is theirs (api/log). */
  personId?: string;
}

/** undefined = the account holder; null = not an id. */
function parsePersonId(v: unknown): string | null | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  return typeof v === "string" && UUID_RE.test(v) ? v.toLowerCase() : null;
}

/** JSON body of POST /api/log: exactly { clientId, scanId, quantity, eatenAt? }. */
export function parseLogJson(input: unknown, now = new Date()): NewLogInput | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const o = input as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!["clientId", "scanId", "quantity", "eatenAt", "personId"].includes(k)) return null;
  const personId = parsePersonId(o.personId);
  if (personId === null) return null;
  if (typeof o.clientId !== "string" || !UUID_RE.test(o.clientId)) return null;
  if (typeof o.scanId !== "string" || !UUID_RE.test(o.scanId)) return null;
  if (typeof o.quantity !== "number" || !Number.isFinite(o.quantity) || o.quantity <= 0 || o.quantity > 100_000) return null;
  const eatenAt = parseEatenAt(o.eatenAt, now);
  if (eatenAt === null) return null;
  return { clientId: o.clientId.toLowerCase(), scanId: o.scanId.toLowerCase(), amount: { grams: o.quantity }, eatenAt, ...(personId ? { personId } : {}) };
}

/** Plain form post (no JavaScript): clientId, scanId, packs, eatenAt (datetime-local, optional). */
export function parseLogForm(fields: Record<string, string>, now = new Date()): NewLogInput | null {
  const { clientId, scanId } = fields;
  if (!clientId || !UUID_RE.test(clientId) || !scanId || !UUID_RE.test(scanId)) return null;
  const amount = parseAmountFields(fields);
  if (!amount) return null;
  const eatenAt = parseEatenAt(fields.eatenAt, now);
  if (eatenAt === null) return null;
  const personId = parsePersonId(fields.personId);
  if (personId === null) return null;
  return { clientId: clientId.toLowerCase(), scanId: scanId.toLowerCase(), amount, eatenAt, ...(personId ? { personId } : {}) };
}

/** `packs` (form stepper) or `quantity` (g/ml). */
export function parseAmountFields(fields: Record<string, unknown>): Amount | null {
  if (fields.packs !== undefined && fields.packs !== "") {
    const p = parseNumber(fields.packs);
    if (p === null || p <= 0 || p > 100) return null;
    // Foods rated per small portion (a spread at 10 g, a cube at 4 g): the stepper counts
    // portions, not 100 g (Retest 3 S5).
    const portion = fields.portion !== undefined && fields.portion !== "" ? parseNumber(fields.portion) : null;
    if (portion !== null) return portion > 0 && portion <= 100 ? { grams: p * portion } : null;
    return { packs: p };
  }
  const q = parseNumber(fields.quantity);
  return q !== null && q > 0 && q <= 100_000 ? { grams: q } : null;
}

export interface LogUpdate {
  amount?: Amount;
  eatenAt?: Date;
}

/** PATCH /api/log/[id] JSON { quantity?, eatenAt? } or the edit form { packs?, eatenAt? }. */
export function parseLogUpdate(input: unknown, now = new Date()): LogUpdate | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const o = input as Record<string, unknown>;
  const out: LogUpdate = {};
  if ((o.quantity !== undefined && o.quantity !== "") || (o.packs !== undefined && o.packs !== "")) {
    const amount = parseAmountFields(o);
    if (!amount) return null;
    out.amount = amount;
  }
  const eatenAt = parseEatenAt(o.eatenAt, now);
  if (eatenAt === null) return null;
  if (eatenAt) out.eatenAt = eatenAt;
  return out.amount || out.eatenAt ? out : null;
}

/** Resolves an amount to g/ml, clamped to (0, 3 packs]. */
export function toGrams(amount: Amount, packSize: number): number | null {
  const raw = "grams" in amount ? amount.grams : amount.packs * packUnit(packSize);
  return clampQuantity(raw, packSize);
}

// ---------------------------------------------------------------- totals (pure)

export interface LogEntryNumbers {
  eatenAt: Date;
  carbsG?: number | null;
  sugarsG: number | null;
  saltG: number | null;
  energyKcal: number | null;
}

export interface NutrientTotal {
  /** null when no entry in the window had this value. */
  total: number | null;
  perDay: number | null;
  /** True when at least one entry is missing this value: the total is a lower bound. */
  lowerBound: boolean;
}

export interface LogTotals {
  days: number;
  count: number;
  sugars: NutrientTotal;
  salt: NutrientTotal;
  kcal: NutrientTotal;
  carbs: NutrientTotal;
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/** Totals for the last `days` days (rolling, ending now). */
export function totalsFor(entries: readonly LogEntryNumbers[], days: number, now = new Date()): LogTotals {
  const since = now.getTime() - days * 24 * 60 * 60 * 1000;
  const inWindow = entries.filter((e) => e.eatenAt.getTime() >= since && e.eatenAt.getTime() <= now.getTime() + FUTURE_SLACK_MS);
  const sum = (pick: (e: LogEntryNumbers) => number | null, round: (v: number) => number): NutrientTotal => {
    let total = 0;
    let known = 0;
    let missing = 0;
    for (const e of inWindow) {
      const v = pick(e);
      if (v === null || !Number.isFinite(v)) missing++;
      else {
        total += v;
        known++;
      }
    }
    if (!known) return { total: null, perDay: null, lowerBound: missing > 0 };
    return { total: round(total), perDay: round(total / days), lowerBound: missing > 0 };
  };
  return {
    days,
    count: inWindow.length,
    sugars: sum((e) => e.sugarsG, r1),
    salt: sum((e) => e.saltG, r1),
    kcal: sum((e) => e.energyKcal, Math.round),
    carbs: sum((e) => e.carbsG ?? null, r1),
  };
}

// ---------------------------------------------------------------- CSV (pure)

/** CSV-injection safe cell: = + - @ and tab at the start are neutralised (as in worker.ts). */
export function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? "" : v instanceof Date ? v.toISOString() : typeof v === "string" ? v : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export interface LogCsvRow {
  id: string;
  eatenAt: Date;
  productId: string;
  productName: string;
  quantity: number;
  unit: "g" | "ml";
  sugarsG: number | null;
  saltG: number | null;
  energyKcal: number | null;
  hasGaps: boolean;
  scanId: string | null;
  carbsG?: number | null;
  fatG?: number | null;
  saturatesG?: number | null;
}

export function logToCsv(rows: readonly LogCsvRow[]): string {
  // New columns go last, so tools reading the earlier columns by position keep working.
  const lines = ["id,eaten_at,product_id,product_name,quantity,unit,sugars_g,salt_g,energy_kcal,missing_values,scan_id,carbs_g,fat_g,saturates_g"];
  for (const r of rows)
    lines.push(
      [r.id, r.eatenAt, r.productId, r.productName, r.quantity, r.unit, r.sugarsG, r.saltG, r.energyKcal, r.hasGaps ? "yes" : "no", r.scanId, r.carbsG ?? null, r.fatG ?? null, r.saturatesG ?? null]
        .map(csvCell)
        .join(","),
    );
  return lines.join("\r\n") + "\r\n";
}

// ---------------------------------------------------------------- database

export interface LogEntry {
  id: string;
  scanId: string | null;
  /** Who ate it: one of the account's people, or null for the account holder. */
  personId: string | null;
  productId: string;
  productName: string;
  kind: "food" | "drink";
  packSize: number;
  quantity: number;
  eatenAt: Date;
  sugarsG: number | null;
  saltG: number | null;
  energyKcal: number | null;
  carbsG: number | null;
  /** Food tracking (2026-12-05). Older entries: worked out from the product, like carbs. */
  fatG: number | null;
  saturatesG: number | null;
  hasGaps: boolean;
}

type Row = typeof schema.consumptionLogs.$inferSelect;

/** The product as it was scanned (stored snapshot), or today's data for an old scan without one. */
async function scanProduct(session: Session, scanId: string): Promise<{ product: CatalogueProduct; scanId: string } | null> {
  const db = await getDb();
  const [row] = await withUser(db, session.userId, (tx) => tx.select().from(schema.scans).where(eq(schema.scans.id, scanId)).limit(1));
  if (!row) return null;
  const product = openSnapshot(session.userId, row.resultEnc)?.product ?? (await getProduct(row.productId));
  return product ? { product, scanId: row.id } : null;
}

function estimateValues(product: Product, grams: number) {
  const est = estimateFor(product, grams);
  return {
    quantity: est.quantity,
    sugarsG: est.sugars_g,
    saltG: est.salt_g,
    energyKcal: est.energy_kcal,
    carbsG: est.carbs_g,
    fatG: est.fat_g,
    saturatesG: est.saturates_g,
    hasGaps: est.hasGaps,
  };
}

export type CreateLogResult = { id: string; created: boolean } | "not_found" | "rate_limited";

export async function createLog(session: Session, input: NewLogInput): Promise<CreateLogResult> {
  const db = await getDb();
  const byClient = () =>
    withUser(db, session.userId, (tx) =>
      tx.select({ id: schema.consumptionLogs.id }).from(schema.consumptionLogs).where(eq(schema.consumptionLogs.clientId, input.clientId)).limit(1),
    );
  // A replay (offline queue, double tap, back-and-resubmit) gets the stored entry back.
  const [seen] = await byClient();
  if (seen) return { id: seen.id, created: false };
  if (!(await rateLimit(`log:${session.userId}`, 300, 3600))) return "rate_limited";
  const src = await scanProduct(session, input.scanId);
  if (!src) return "not_found";
  const grams = toGrams(input.amount, src.product.packSize);
  if (grams === null) return "not_found";
  const values = estimateValues(src.product, grams);
  const rows = await withUser(db, session.userId, (tx) =>
    tx
      .insert(schema.consumptionLogs)
      .values({
        userId: session.userId,
        scanId: src.scanId,
        ...(input.personId ? { personId: input.personId } : {}),
        productId: src.product.id,
        productVersionId: src.product.versionId,
        ...values,
        ...(input.eatenAt ? { eatenAt: input.eatenAt } : {}),
        clientId: input.clientId,
      })
      .onConflictDoNothing()
      .returning({ id: schema.consumptionLogs.id }),
  );
  if (rows[0]) {
    // If it was offered to them as an option in the last 30 days (and they opted in), note it.
    logFollowUp(session.userId, "eaten", src.product.id);
    return { id: rows[0].id, created: true };
  }
  // Lost a race with a concurrent replay of the same client id.
  const [again] = await byClient();
  return again ? { id: again.id, created: false } : "not_found";
}

/** Product facts for showing an entry: from the scan snapshot if it still exists, else today's data. */
async function describe(session: Session, rows: readonly Row[]): Promise<LogEntry[]> {
  const db = await getDb();
  const scanIds = [...new Set(rows.map((r) => r.scanId).filter((x): x is string => !!x))];
  const snaps = new Map<string, CatalogueProduct>();
  if (scanIds.length) {
    const scans = await withUser(db, session.userId, (tx) => tx.select().from(schema.scans).where(inArray(schema.scans.id, scanIds)));
    for (const s of scans) {
      const p = openSnapshot(session.userId, s.resultEnc)?.product;
      if (p) snaps.set(s.id, p);
    }
  }
  const live = new Map<string, CatalogueProduct | null>();
  const out: LogEntry[] = [];
  for (const r of rows) {
    let p = r.scanId ? snaps.get(r.scanId) : undefined;
    if (!p) {
      if (!live.has(r.productId)) live.set(r.productId, await getProduct(r.productId));
      p = live.get(r.productId) ?? undefined;
    }
    out.push({
      id: r.id,
      scanId: r.scanId,
      personId: r.personId ?? null,
      productId: r.productId,
      productName: p?.name ?? "This product is no longer in NutriLens",
      kind: p?.kind ?? "food",
      packSize: p?.packSize ?? 0,
      quantity: r.quantity,
      eatenAt: r.eatenAt,
      sugarsG: r.sugarsG,
      saltG: r.saltG,
      energyKcal: r.energyKcal,
      // Entries logged before carbohydrate was stored (Retest 2 N7): worked out from the product.
      carbsG: r.carbsG ?? (p && typeof p.carbs_g === "number" ? Math.round(((p.carbs_g * r.quantity) / 100) * 10) / 10 : null),
      // Entries logged before fat was stored (migration 0024): the same, from the product.
      fatG: r.fatG ?? (p && typeof p.nutr.fat_g === "number" ? Math.round(((p.nutr.fat_g * r.quantity) / 100) * 10) / 10 : null),
      saturatesG: r.saturatesG ?? (p && typeof p.nutr.saturates_g === "number" ? Math.round(((p.nutr.saturates_g * r.quantity) / 100) * 10) / 10 : null),
      hasGaps: r.hasGaps,
    });
  }
  return out;
}

/**
 * Whose entries: the account holder's (null or left out), one person's (their id), or "all".
 * The default is the account holder alone, so a child's food never counts towards a parent's day.
 */
export type LogOwner = string | null | "all";

function ownedBy(owner: LogOwner | undefined) {
  if (owner === "all") return undefined;
  return owner ? eq(schema.consumptionLogs.personId, owner) : isNull(schema.consumptionLogs.personId);
}

/** Entries logged from one scan for one person (default: the account holder), newest first. */
export async function listLogsForScan(session: Session, scanId: string, owner?: LogOwner): Promise<LogEntry[]> {
  if (!UUID_RE.test(scanId)) return [];
  if (owner && owner !== "all" && !UUID_RE.test(owner)) return [];
  const db = await getDb();
  const rows = await withUser(db, session.userId, (tx) =>
    tx.select().from(schema.consumptionLogs).where(and(eq(schema.consumptionLogs.scanId, scanId), ownedBy(owner))).orderBy(desc(schema.consumptionLogs.eatenAt)).limit(50),
  );
  return describe(session, rows);
}

/** Entries since `since` (default: the last 30 days) for one person (default: the account holder), newest first. */
export async function listMyLogs(session: Session, opts: { since?: Date; limit?: number; owner?: LogOwner } = {}): Promise<LogEntry[]> {
  const since = opts.since ?? new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  if (opts.owner && opts.owner !== "all" && !UUID_RE.test(opts.owner)) return [];
  const db = await getDb();
  const rows = await withUser(db, session.userId, (tx) =>
    tx
      .select()
      .from(schema.consumptionLogs)
      .where(and(gte(schema.consumptionLogs.eatenAt, since), ownedBy(opts.owner)))
      .orderBy(desc(schema.consumptionLogs.eatenAt))
      .limit(Math.min(opts.limit ?? 1000, 5000)),
  );
  return describe(session, rows);
}

export async function getMyLog(session: Session, id: string): Promise<LogEntry | null> {
  if (!UUID_RE.test(id)) return null;
  const db = await getDb();
  const rows = await withUser(db, session.userId, (tx) => tx.select().from(schema.consumptionLogs).where(eq(schema.consumptionLogs.id, id)).limit(1));
  if (!rows[0]) return null;
  return (await describe(session, rows))[0] ?? null;
}

/** Per-100 g/ml facts and pack size for the live preview in the edit form. */
export async function logProduct(session: Session, entry: Pick<LogEntry, "scanId" | "productId">): Promise<CatalogueProduct | null> {
  if (entry.scanId) {
    const src = await scanProduct(session, entry.scanId);
    if (src) return src.product;
  }
  return getProduct(entry.productId);
}

export type UpdateLogResult = "updated" | "not_found" | "rate_limited";

export async function updateLog(session: Session, id: string, update: LogUpdate): Promise<UpdateLogResult> {
  if (!UUID_RE.test(id)) return "not_found";
  const db = await getDb();
  const [row] = await withUser(db, session.userId, (tx) => tx.select().from(schema.consumptionLogs).where(eq(schema.consumptionLogs.id, id)).limit(1));
  if (!row) return "not_found";
  if (!(await rateLimit(`log:${session.userId}`, 300, 3600))) return "rate_limited";
  const set: Partial<typeof schema.consumptionLogs.$inferInsert> = { updatedAt: new Date() };
  if (update.eatenAt) set.eatenAt = update.eatenAt;
  if (update.amount) {
    const product = await logProduct(session, row);
    if (product) {
      const grams = toGrams(update.amount, product.packSize);
      if (grams === null) return "not_found";
      Object.assign(set, estimateValues(product, grams));
    } else {
      // The product is gone: scale the stored estimates instead (same data, new amount).
      if (!("grams" in update.amount)) return "not_found";
      const grams = Math.min(update.amount.grams, row.quantity * 12);
      const k = grams / row.quantity;
      const scale = (v: number | null, round: (x: number) => number) => (v === null ? null : round(v * k));
      Object.assign(set, {
        quantity: grams,
        sugarsG: scale(row.sugarsG, r1),
        saltG: scale(row.saltG, r1),
        energyKcal: scale(row.energyKcal, Math.round),
        carbsG: scale(row.carbsG ?? null, r1),
        fatG: scale(row.fatG ?? null, r1),
        saturatesG: scale(row.saturatesG ?? null, r1),
      });
    }
  }
  await withUser(db, session.userId, (tx) => tx.update(schema.consumptionLogs).set(set).where(eq(schema.consumptionLogs.id, id)));
  return "updated";
}

export async function deleteLog(session: Session, id: string): Promise<boolean> {
  if (!UUID_RE.test(id)) return false;
  if (!(await rateLimit(`log:${session.userId}`, 300, 3600))) return false;
  const db = await getDb();
  const rows = await withUser(db, session.userId, (tx) =>
    tx.delete(schema.consumptionLogs).where(eq(schema.consumptionLogs.id, id)).returning({ id: schema.consumptionLogs.id }),
  );
  return rows.length > 0;
}

/** Everything logged for a person who was removed from the account. */
export async function deleteLogsOfPerson(session: Session, personId: string): Promise<number> {
  if (!UUID_RE.test(personId)) return 0;
  const db = await getDb();
  const rows = await withUser(db, session.userId, (tx) =>
    tx.delete(schema.consumptionLogs).where(eq(schema.consumptionLogs.personId, personId)).returning({ id: schema.consumptionLogs.id }),
  );
  return rows.length;
}

/** The whole log as CSV (F14), oldest first: everyone on the account. */
export async function myLogCsv(session: Session): Promise<string> {
  const entries = await listMyLogs(session, { since: new Date(0), limit: 5000, owner: "all" });
  return logToCsv(
    entries.reverse().map((e) => ({
      id: e.id,
      eatenAt: e.eatenAt,
      productId: e.productId,
      productName: e.productName,
      quantity: e.quantity,
      unit: e.kind === "drink" ? "ml" : "g",
      sugarsG: e.sugarsG,
      saltG: e.saltG,
      energyKcal: e.energyKcal,
      hasGaps: e.hasGaps,
      scanId: e.scanId,
      carbsG: e.carbsG,
      fatG: e.fatG,
      saturatesG: e.saturatesG,
    })),
  );
}
