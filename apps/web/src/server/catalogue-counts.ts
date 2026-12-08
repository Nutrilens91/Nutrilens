/**
 * Catalogue counts (admin audit 2026-11-28, P2 item 1): every figure the admin pages show about
 * the size and state of the catalogue, defined once. The dashboard, Verify, Coverage, Launch
 * gates and Products pages all read from here, so "how many are checked against the pack" has
 * one answer everywhere.
 *
 * Definitions:
 * - live: in the catalogue. Status verified or unverified, a live version, not merged into
 *   another product, and not demo data (outside tests). Anyone can open it by link.
 * - soldInNigeria: live, and toProduct() decides it is sold here (the rule search uses).
 * - shownInSearch: live, sold in Nigeria, with a real product name and a category: what a
 *   shopper finds by default.
 * - packChecked: live, status verified, and the current version's review note does not say it
 *   was verified in bulk or auto-checked. Only these count towards the launch gate.
 * - autoChecked: live, and either the review note starts "Bulk-verified" / "Auto-checked"
 *   (whatever the status) or the record came from Foodinfo.
 * - community: the remaining live products.
 * - notYetChecked: autoChecked + community (the verification queue).
 * - underReview: live, with values that can't be right ("Data under review", no score).
 * - rejected: taken out (status rejected), not merged.
 * - pending: new products waiting for a second reviewer (status pending), not merged.
 *
 * No "server-only" and no "@/" aliases at the top level: launch-gates-core.ts (and so the release
 * CLI) imports the SQL counts. The full loader imports the app's database and catalogue lazily.
 */
import { assess, NO_NEEDS, type TrustLevel } from "@nutrilens/rules";
import { and, eq, inArray, isNull, schema, sql, type Db } from "@nutrilens/db";
import type { CatalogueProduct } from "../lib/catalogue-types";
import { BULK_VERIFIED, trustLevel } from "../lib/catalogue-quality";

// ---------------------------------------------------------------- trust (one rule)

/** A review note left by bulk verification or an automatic check (BULK_VERIFIED): not a pack check. */
export function isAutoCheckedNote(note: string | null | undefined): boolean {
  return BULK_VERIFIED.test(note ?? "");
}

/**
 * The trust level the counts use: trustLevel() from catalogue-quality (a bulk-verified or
 * auto-checked note means auto-checked whatever the status, so the figures are the same before
 * and after migration 0020 moves bulk-verified records back to unverified).
 */
export function catalogueTrust(o: { status: string; source: string; reviewNote?: string | null }): TrustLevel {
  return trustLevel(o);
}

// ---------------------------------------------------------------- the figures

export interface CatalogueCounts {
  live: number;
  soldInNigeria: number;
  shownInSearch: number;
  packChecked: number;
  autoChecked: number;
  community: number;
  notYetChecked: number;
  underReview: number;
  rejected: number;
  pending: number;
}

/** What each figure counts, in words, for labels and tooltips. */
export const COUNT_LABEL: Record<keyof CatalogueCounts, string> = {
  live: "Products in the catalogue",
  soldInNigeria: "Sold in Nigeria",
  shownInSearch: "Shown in search",
  packChecked: "Checked against the pack",
  autoChecked: "Auto-checked imports",
  community: "Community data",
  notYetChecked: "Not yet checked against a pack",
  underReview: "Data under review",
  rejected: "Rejected (taken out)",
  pending: "New, waiting for a second reviewer",
};

/** One live product, reduced to what the counts need. */
export interface CountRow {
  status: string;
  source: string;
  reviewNote: string | null;
  soldInNigeria: boolean;
  shownInSearch: boolean;
  underReview: boolean;
}

/** Pure: the figures from live products plus the status counts. */
export function tallyCatalogue(rows: readonly CountRow[], other: { rejected: number; pending: number }): CatalogueCounts {
  const c: CatalogueCounts = { live: 0, soldInNigeria: 0, shownInSearch: 0, packChecked: 0, autoChecked: 0, community: 0, notYetChecked: 0, underReview: 0, ...other };
  for (const r of rows) {
    c.live++;
    if (r.soldInNigeria) c.soldInNigeria++;
    if (r.shownInSearch) c.shownInSearch++;
    if (r.underReview) c.underReview++;
    const t = catalogueTrust(r);
    if (t === "pack_checked") c.packChecked++;
    else if (t === "auto_checked") c.autoChecked++;
    else c.community++;
  }
  c.notYetChecked = c.autoChecked + c.community;
  return c;
}

/** A live product row and its catalogue view → what the counts need. */
export function countRowFor(row: { p: { status: string; source: string }; v: { reviewNote: string | null } }, product: CatalogueProduct): CountRow {
  return {
    status: row.p.status,
    source: row.p.source,
    reviewNote: row.v.reviewNote,
    soldInNigeria: !!product.soldInNigeria,
    shownInSearch: !!product.soldInNigeria && !product.junkName && product.categoryId !== "uncategorised",
    underReview: !!assess(product, NO_NEEDS).underReview,
  };
}

// ---------------------------------------------------------------- SQL

export const LIVE_STATUSES = ["verified", "unverified"] as const;

/** Live products (join the current version on products.current_version_id). */
export function liveProductsWhere(includeDemo: boolean) {
  return and(isNull(schema.products.mergedIntoId), inArray(schema.products.status, [...LIVE_STATUSES]), includeDemo ? undefined : eq(schema.products.isDemo, false));
}

/** Rejected and pending products (not merged; demo data left out unless asked for). */
export async function countStatuses(db: Db, includeDemo: boolean): Promise<{ rejected: number; pending: number }> {
  const rows = await db
    .select({ status: schema.products.status, n: sql<number>`count(*)::int` })
    .from(schema.products)
    .where(and(isNull(schema.products.mergedIntoId), inArray(schema.products.status, ["rejected", "pending"]), includeDemo ? undefined : eq(schema.products.isDemo, false)))
    .groupBy(schema.products.status);
  const get = (s: string) => Number(rows.find((r) => r.status === s)?.n ?? 0);
  return { rejected: get("rejected"), pending: get("pending") };
}

/**
 * Live products by trust level, in SQL (for the launch gate and the CLI). Grouped by status,
 * source and the start of the review note; each group is classified with catalogueTrust().
 */
export async function countTrust(db: Db, includeDemo: boolean): Promise<{ live: number; packChecked: number; autoChecked: number; community: number }> {
  const note = sql<string>`left(coalesce(${schema.productVersions.reviewNote}, ''), 20)`;
  const groups = await db
    .select({ status: schema.products.status, source: schema.products.source, note, n: sql<number>`count(*)::int` })
    .from(schema.products)
    .innerJoin(schema.productVersions, eq(schema.productVersions.id, schema.products.currentVersionId))
    .where(liveProductsWhere(includeDemo))
    .groupBy(schema.products.status, schema.products.source, note);
  const out = { live: 0, packChecked: 0, autoChecked: 0, community: 0 };
  for (const g of groups) {
    const n = Number(g.n);
    out.live += n;
    const t = catalogueTrust({ status: g.status, source: g.source, reviewNote: g.note });
    if (t === "pack_checked") out.packChecked += n;
    else if (t === "auto_checked") out.autoChecked += n;
    else out.community += n;
  }
  return out;
}

// ---------------------------------------------------------------- the app's loader

export type LiveRow = {
  p: typeof schema.products.$inferSelect;
  v: typeof schema.productVersions.$inferSelect;
  c: typeof schema.categories.$inferSelect;
};

/** Every live product with its current version and category (coverage reuses these rows). */
export async function loadLiveRows(db: Db, includeDemo: boolean): Promise<LiveRow[]> {
  return db
    .select({ p: schema.products, v: schema.productVersions, c: schema.categories })
    .from(schema.products)
    .innerJoin(schema.productVersions, eq(schema.productVersions.id, schema.products.currentVersionId))
    .innerJoin(schema.categories, eq(schema.categories.id, schema.productVersions.categoryId))
    .where(liveProductsWhere(includeDemo))
    .limit(20_000);
}

/**
 * Every figure, for the admin pages. Pass `loaded` when the caller already read the live rows
 * (coverage), so they are read once. Server only (lazy imports keep this file CLI-safe).
 */
export async function catalogueCounts(loaded?: { rows: readonly CountRow[] }): Promise<CatalogueCounts> {
  const [{ getDb }, { config }] = await Promise.all([import("./db"), import("./config")]);
  const db = await getDb();
  const rows = loaded?.rows ?? (await liveCountRows(db, config.showDemo));
  return tallyCatalogue(rows, await countStatuses(db, config.showDemo));
}

/** The live rows reduced to CountRows, through toProduct (the one "sold in Nigeria" rule). */
export async function liveCountRows(db: Db, includeDemo: boolean, rows?: readonly LiveRow[]): Promise<CountRow[]> {
  const { toProduct } = await import("./catalogue");
  return (rows ?? (await loadLiveRows(db, includeDemo))).map((r) => countRowFor(r, toProduct(r)));
}
