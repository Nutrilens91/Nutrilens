import "server-only";
import { assess, NO_NEEDS, normalize } from "@nutrilens/rules";
import { gte, schema, sql } from "@nutrilens/db";
import type { CatalogueProduct } from "@/lib/catalogue-types";
import { EVERYDAY_FOODS, foldWords, isLineText } from "@/lib/everyday-foods";
import { config } from "./config";
import { getDb } from "./db";
import { toProduct } from "./catalogue";
import { catalogueCounts, catalogueTrust, countRowFor, loadLiveRows, type CatalogueCounts } from "./catalogue-counts";
import { restoredIds } from "./removed-products";

/**
 * Catalogue coverage (fix plan P1-03, P1-04, P1-05, P1-06, P1-08, P1-10): how much of what
 * people look up can actually be scored, which top Nigerian brands are thin, and the work lists
 * that need a reviewer. No personal data: demand is a per-product daily count.
 */

/** One more scan or open of a product today (P1-04). Never fails the caller. */
export async function countDemand(productId: string): Promise<void> {
  try {
    const db = await getDb();
    const day = new Date().toISOString().slice(0, 10);
    await db
      .insert(schema.productDemand)
      .values({ productId, day, count: 1 })
      .onConflictDoUpdate({ target: [schema.productDemand.productId, schema.productDemand.day], set: { count: sql`${schema.productDemand.count} + 1` } });
  } catch {
    /* a counter must never break a scan */
  }
}

/**
 * The brands the fix plan names as the top sellers in Nigeria (P1-03), with the names their
 * products are sold under. Each needs its best-sellers in the catalogue, checked against the pack.
 */
export const PRIORITY_BRANDS: readonly { brand: string; names: readonly string[] }[] = [
  { brand: "Dangote", names: ["dangote"] },
  { brand: "Honeywell", names: ["honeywell"] },
  { brand: "Golden Penny", names: ["golden penny"] },
  { brand: "Nestlé Nigeria", names: ["nestle", "milo", "maggi", "golden morn", "nescafe", "nido", "cerelac"] },
  { brand: "Cadbury Nigeria", names: ["cadbury", "bournvita", "tom tom", "buttermint"] },
  { brand: "Indomie", names: ["indomie", "dufil"] },
  { brand: "Peak", names: ["peak"] },
  { brand: "Three Crowns", names: ["three crowns"] },
  { brand: "Kings", names: ["kings"] },
  { brand: "Power Oil", names: ["power oil"] },
  { brand: "Mamador", names: ["mamador"] },
  { brand: "Gino", names: ["gino"] },
  { brand: "La Casera", names: ["la casera"] },
  { brand: "Chi", names: ["chi", "chivita", "hollandia"] },
  { brand: "Nigerian Breweries", names: ["nigerian breweries", "maltina", "amstel malta", "fayrouz", "goldberg"] },
  { brand: "Guinness", names: ["guinness", "malta guinness"] },
];

/** The share of the top products that must be complete enough to score (P1-04). */
export const COVERAGE_TARGET = 0.8;
export const TOP_N = 500;
export const STALE_DAYS = 180;

export interface CoverageReport {
  /** The catalogue figures every admin page shows (catalogue-counts.ts). */
  counts: CatalogueCounts;
  total: number;
  soldInNigeria: number;
  scoreable: number;
  packChecked: number;
  top: { size: number; scoreable: number; share: number; meetsTarget: boolean; byDemand: boolean };
  brands: { brand: string; products: number; scoreable: number; packChecked: number }[];
  /** The everyday-foods checklist (lib/everyday-foods.ts): what the catalogue holds of each line. */
  everyday: { group: string; lines: { name: string; products: number; scoreable: number }[] }[];
  lists: {
    underReview: CatalogueProduct[];
    junkNames: CatalogueProduct[];
    noBrand: CatalogueProduct[];
    uncategorised: CatalogueProduct[];
    unitGuessed: CatalogueProduct[];
    stale: CatalogueProduct[];
    notScoreable: (CatalogueProduct & { demand: number })[];
    /** No ingredient list and not pack-checked, most looked-up first (task list after Retest 4, A4). */
    packCheck: (CatalogueProduct & { demand: number; restored: boolean })[];
  };
}

/** How many products the pack-check list shows. */
export const PACK_CHECK_LIMIT = 500;

/** Complete enough to score: a general verdict with a score, not under review. */
function scoreable(p: CatalogueProduct): boolean {
  const a = assess(p, NO_NEEDS);
  return a.score !== null && !a.underReview;
}

function brandMatches(p: CatalogueProduct, names: readonly string[]): boolean {
  const text = ` ${normalize(`${p.brand} ${p.storedName ?? p.name}`)} `;
  return names.some((n) => text.includes(` ${n} `));
}

export async function coverageReport(): Promise<CoverageReport> {
  const db = await getDb();
  // The same live rows and definitions as every other admin page (catalogue-counts.ts).
  const rows = await loadLiveRows(db, config.showDemo);
  const products = rows.map(toProduct);
  const counts = await catalogueCounts({ rows: rows.map((r, i) => countRowFor(r, products[i]!)) });
  const trust = new Map(rows.map((r) => [r.p.id, catalogueTrust({ status: r.p.status, source: r.p.source, reviewNote: r.v.reviewNote })]));
  const packChecked = (p: CatalogueProduct) => trust.get(p.id) === "pack_checked";
  const since = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
  const demandRows = await db
    .select({ id: schema.productDemand.productId, n: sql<number>`sum(${schema.productDemand.count})::int` })
    .from(schema.productDemand)
    .where(gte(schema.productDemand.day, since))
    .groupBy(schema.productDemand.productId);
  const demand = new Map(demandRows.map((r) => [r.id, Number(r.n)]));
  const ok = new Map(products.map((p) => [p.id, scoreable(p)]));

  // Top N: most looked up in the last 90 days, then Nigerian products of the priority brands,
  // then other Nigerian products. Until there is demand data the ranking says so.
  const priority = (p: CatalogueProduct) => PRIORITY_BRANDS.some((b) => brandMatches(p, b.names));
  const ranked = products
    .filter((p) => p.soldInNigeria)
    .sort((x, y) => (demand.get(y.id) ?? 0) - (demand.get(x.id) ?? 0) || Number(priority(y)) - Number(priority(x)) || x.name.localeCompare(y.name));
  const top = ranked.slice(0, TOP_N);
  const topOk = top.filter((p) => ok.get(p.id)).length;
  const share = top.length ? topOk / top.length : 0;
  const stale = Date.now() - STALE_DAYS * 86_400_000;
  const restored = await restoredIds(db);

  // Products a shopper can find (named, and sold in Nigeria), with brand and name folded once.
  const findable = products.filter((p) => !p.junkName && p.soldInNigeria).map((p) => ({ p, text: foldWords(`${p.brand} ${p.storedName ?? p.name}`) }));

  return {
    counts,
    total: counts.live,
    soldInNigeria: counts.soldInNigeria,
    scoreable: products.filter((p) => ok.get(p.id)).length,
    packChecked: counts.packChecked,
    top: { size: top.length, scoreable: topOk, share, meetsTarget: top.length > 0 && share >= COVERAGE_TARGET, byDemand: demand.size > 0 },
    brands: PRIORITY_BRANDS.map((b) => {
      const mine = products.filter((p) => brandMatches(p, b.names));
      return { brand: b.brand, products: mine.length, scoreable: mine.filter((p) => ok.get(p.id)).length, packChecked: mine.filter(packChecked).length };
    }),
    everyday: EVERYDAY_FOODS.map((g) => ({
      group: g.group,
      lines: g.lines.map((line) => {
        const mine = findable.filter((x) => isLineText(line, x.text)).map((x) => x.p);
        return { name: line.name, products: mine.length, scoreable: mine.filter((p) => ok.get(p.id)).length };
      }),
    })),
    lists: {
      underReview: products.filter((p) => assess(p, NO_NEEDS).underReview).slice(0, 100),
      junkNames: products.filter((p) => p.junkName).slice(0, 100),
      noBrand: products.filter((p) => !p.brand && !p.junkName && p.soldInNigeria).slice(0, 100),
      uncategorised: products.filter((p) => p.categoryId === "uncategorised" && !p.junkName).slice(0, 100),
      unitGuessed: products.filter((p) => p.unitGuessed && !packChecked(p)).slice(0, 100),
      stale: products.filter((p) => p.lastCheckedAt && new Date(p.lastCheckedAt).getTime() < stale).slice(0, 100),
      notScoreable: top
        .filter((p) => !ok.get(p.id))
        .map((p) => ({ ...p, demand: demand.get(p.id) ?? 0 }))
        .slice(0, 100),
      packCheck: products
        .filter((p) => p.ingredients.length === 0 && !packChecked(p))
        .map((p) => ({ ...p, demand: demand.get(p.id) ?? 0, restored: restored.has(p.id) }))
        .sort((x, y) => y.demand - x.demand || Number(y.restored) - Number(x.restored) || x.name.localeCompare(y.name))
        .slice(0, PACK_CHECK_LIMIT),
    },
  };
}
