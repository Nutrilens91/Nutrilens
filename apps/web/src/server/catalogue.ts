import "server-only";
import { joinPrecautions, normalize, originOf, parseBarcode, parseIngredients, type ExtraNutrients, type Product } from "@nutrilens/rules";
import {
  brandFromName,
  caffeineEstimate,
  cleanBrand,
  cleanIngredientText,
  cleanMayContain,
  displayBrand,
  displayName,
  fixedCategory,
  inferBrand,
  isJunkName,
  isNigerianBrand,
  isTypicalRecipe,
  looksForeignLanguage,
  stripSize,
  trustLevel,
} from "@/lib/catalogue-quality";
import { DEMO_PRODUCTS } from "@nutrilens/rules/fixtures";
import { and, asc, eq, inArray, isNotNull, isNull, ne, schema, sql, type Db } from "@nutrilens/db";
import type { CatalogueProduct } from "@/lib/catalogue-types";
import { searchTerms, squash } from "@/lib/search-terms";
import { config } from "./config";
import { getDb } from "./db";
import { ALCOHOL, categorise } from "./categorise";
import { mapOffProduct, OFF_FIELDS, type OffImport } from "./off-map";
import { storeExternalProduct } from "./external-import";
import { isRemovedBarcode } from "./removed-products";
import { foodinfoSettings, importFoodinfoBarcode } from "./foodinfo";

/**
 * Public catalogue reads and barcode lookup (Phase 3). No personal data here.
 *
 * Only products with a live version and status verified/unverified are visible. Pending
 * (new, awaiting a second reviewer) and rejected products are hidden. Merged products
 * redirect to the product they were merged into.
 */

type Row = {
  p: typeof schema.products.$inferSelect;
  v: typeof schema.productVersions.$inferSelect;
  c: typeof schema.categories.$inferSelect;
  /** The reading of this version's label text, if there is one (label-readings.ts). */
  r?: typeof schema.labelReadings.$inferSelect | null;
};

/** Calories per 100 no ready-to-drink product reaches: a panel above it is a powder's, per 100 g. */
const POWDER_MIN_KCAL = 250;

export function toProduct({ p, v: asStored, c, r }: Row): CatalogueProduct {
  // A powder filed as a drink (fix list 2026-11-28 P1-6): the chocolate and malted drink powders
  // category was a drink category until migration 0025, so the Nigerian Milo (per 100 g: 52.7 g
  // sugar) was read per 100 ml and stayed "Data under review". Versions can't be edited: the
  // panel says what it is.
  const v = asStored.categoryId === "chocolate-drinks" && asStored.kind === "drink" && (asStored.energyKcal ?? 0) >= POWDER_MIN_KCAL ? { ...asStored, kind: "food" as const } : asStored;
  // A reading staff confirmed against the pack replaces the stored text: the product is read
  // from the English list like any other. One they haven't confirmed yet only rides along
  // (Product.reading): the engine uses it to find allergens in a list it can't read itself.
  const confirmed = r?.status === "confirmed" && r.isIngredientList ? r : null;
  const machine = r?.status === "machine" && r.isIngredientList ? r : null;
  // Label boilerplate isn't an ingredient (Retest 1 N8).
  const text = cleanIngredientText(confirmed ? confirmed.ingredientsEn : v.ingredientsText);
  const parsed = text ? parseIngredients(text) : null;
  const ingredients = parsed ? parsed.items.map((i) => i.text) : [];
  const read = machine ? parseIngredients(machine.ingredientsEn) : null;
  // Old bulk-verification notes say "Verified"; the trust scale calls it auto-checked (Retest 1 P0-07).
  const stored = v.notes.map((n) => n.replace(/^Verified in bulk from Open Food Facts data/, "Auto-checked in bulk from Open Food Facts data"));
  const notes = confirmed
    ? [...stored, `The ingredient list was translated from ${confirmed.language} and checked by NutriLens staff.`]
    : machine
      ? [...stored, `The ingredient list is in ${machine.language}. A machine translation is used until NutriLens staff have checked it.`]
      : stored;
  // Fix plan 2026-11-25: one trust scale, proof of Nigerian sale, demo data kept out.
  const demo = p.isDemo && !config.showDemo;
  // In tests the demo products stand in for checked Nigerian products.
  const testDemo = p.isDemo && config.showDemo;
  const trust = trustLevel({ status: p.status, source: p.source, reviewNote: v.reviewNote });
  // Proof of the Nigerian product: a 615 barcode, a NAFDAC number, Foodinfo, a pack check, or a
  // reviewer's confirmation (Retest 1 N4).
  const origin =
    testDemo || p.originConfirmed ? "nigeria" : originOf({ barcode: p.barcode, nafdac: p.nafdac, source: v.source === "submission" ? "submission" : p.source, trust });
  const countries = p.countries ?? [];
  // A brand worked out from the name goes through the same fixes ("Golden Morn" → Nestlé, Retest 3 P1-05).
  // Bigi Cola and Aquarina were filed under Coca-Cola (fix list 2026-11-28): the name decides.
  const brand = brandFromName(v.name) ?? (cleanBrand(v.brand) || cleanBrand(inferBrand(v.name)));
  // Sold here (one rule for search, options and the product page): proof of origin, our own
  // records, the record's own Nigeria listing, or a brand on Nigerian shelves only when the record
  // names no other country; and a name not in another language. Retest 2 R2: a shared brand
  // name alone let Czech Hollandia yoghurts and Spanish La Casera wines through.
  // Retest 3 R2: a community "Nigeria" tag next to other countries isn't proof on its own
  // (Tempranillo 2015, Chobani, Pocari Sweat). With other countries listed, the brand must also
  // be one sold on Nigerian shelves.
  // Retest 4 C5: a lone community "Nigeria" tag isn't proof either (Pocari Sweat, a Japanese
  // record tagged only "Nigeria"). Community data needs the brand to be one sold here as well.
  const nigerianBrand = isNigerianBrand(brand, v.name);
  const listedForNigeria = countries.includes("nigeria") && (nigerianBrand || (countries.length === 1 && trust !== "community"));
  const soldInNigeria =
    !looksForeignLanguage(v.name) &&
    (origin === "nigeria" || p.source === "nutrilens" || listedForNigeria || (countries.length === 0 && nigerianBrand));
  const categoryId = fixedCategory(v.categoryId, v.kind, v.packSize);
  const extra: ExtraNutrients = { ...(v.extra ?? {}) };
  // Versions stored before migration 0013 keep sodium in the raw label (g): show it in mg.
  const labelSodium = v.label?.sodium;
  if (extra.sodium_mg === undefined && typeof labelSodium === "number" && v.labelBasis !== "serving") extra.sodium_mg = Math.round(labelSodium * 1000);
  // Caffeine the label doesn't give: a typical amount, marked as an estimate (Retest 1 P2-11).
  const estimated: ("caffeine_mg")[] = [];
  const caffeine = typeof extra.caffeine_mg === "number" ? null : caffeineEstimate({ categoryId, name: v.name, ingredients, kind: v.kind });
  if (caffeine !== null) {
    extra.caffeine_mg = caffeine;
    estimated.push("caffeine_mg");
  }
  return {
    id: p.id,
    name: displayName(stripSize(v.name), brand),
    storedName: v.name,
    brand: displayBrand(brand),
    categoryId,
    categoryName: categoryId === v.categoryId ? c.name : categoryId === "milk" ? "Milk (liquid and evaporated)" : "Milk powder",
    estimated,
    kind: v.kind,
    packSize: v.packSize ?? 0,
    // Only a pack check counts as verified (P0-07): bulk-verified imports are "auto-checked".
    verified: trust === "pack_checked",
    trust,
    origin,
    soldInNigeria,
    demo,
    dataIssues: v.problems ?? [],
    allergensReviewed: trust === "pack_checked" || p.allergensReviewed,
    servingSize: v.servingSize,
    extra,
    nafdac: p.nafdac,
    countries,
    certifications: p.certifications ?? [],
    manufacturer: p.manufacturer,
    madeIn: p.madeIn,
    description: p.description,
    imageUrl: p.imageUrl,
    processingGrade: p.processingGrade,
    lastCheckedAt: (p.lastCheckedAt ?? v.reviewedAt ?? v.createdAt)?.toISOString() ?? null,
    // A drink labelled per 100 g. In a drink category the product is a ready-to-drink liquid,
    // where 100 g and 100 ml are within a few per cent: nothing to warn a shopper about
    // (priority fix list 2026-12-10, item 9). A drink filed under a food category (a
    // ready-to-drink product among powders) keeps the notice until staff confirm the unit.
    unitGuessed: v.kind === "drink" && v.labelBasis === "100g" && c.kind !== "drink",
    junkName: isJunkName(v.name, v.brand),
    completeness: v.completeness,
    ingredients,
    ...(isTypicalRecipe(v.reviewNote) && !confirmed ? { ingredientsTypical: true } : {}),
    // Kept apart from the list but matched like it ("Allergy advice: contains milk").
    allergyAdvice: parsed?.advice ?? "",
    // Precautionary statements written in the ingredient text count as traces (audit M8).
    mayContain: cleanMayContain(confirmed ? joinPrecautions(confirmed.mayContainEn, parsed?.mayContain) : joinPrecautions(v.mayContain, parsed?.mayContain)),
    ...(machine && read
      ? {
          reading: {
            language: machine.language,
            ingredients: read.items.map((i) => i.text),
            allergyAdvice: read.advice,
            mayContain: joinPrecautions(machine.mayContainEn, read.mayContain),
          },
        }
      : {}),
    nutr: {
      energy_kcal: v.energyKcal,
      fat_g: v.fatG,
      saturates_g: v.saturatesG,
      sugars_g: v.sugarsG,
      salt_g: v.saltG,
    },
    barcode: p.barcode,
    status: p.status,
    source: p.source,
    versionId: v.id,
    versionNo: v.versionNo,
    notes,
    carbs_g: v.carbsG,
    protein_g: v.proteinG,
    fibre_g: v.fibreG,
    sourceRef: v.source === "off" || v.source === "foodinfo" ? v.sourceRef : null,
  };
}

/** The hash of a version's label text, as label-reader.ts labelTextHash() computes it. */
const LABEL_TEXT_HASH = sql`encode(sha256(convert_to(${schema.productVersions.ingredientsText} || chr(10) || '--may-contain--' || chr(10) || ${schema.productVersions.mayContain}, 'UTF8')), 'hex')`;

function liveQuery(db: Db) {
  return db
    .select({ p: schema.products, v: schema.productVersions, c: schema.categories, r: schema.labelReadings })
    .from(schema.products)
    .innerJoin(schema.productVersions, eq(schema.productVersions.id, schema.products.currentVersionId))
    .innerJoin(schema.categories, eq(schema.categories.id, schema.productVersions.categoryId))
    .leftJoin(schema.labelReadings, eq(schema.labelReadings.textHash, LABEL_TEXT_HASH));
}

/** Live, and not demo data outside tests (fix plan P0-06). Read at call time. */
function visible() {
  return config.showDemo
    ? inArray(schema.products.status, ["verified", "unverified"])
    : and(inArray(schema.products.status, ["verified", "unverified"]), eq(schema.products.isDemo, false));
}

/** Words that name the company rather than the product ("Golden Penny Foods" is Golden Penny). */
const COMPANY_WORDS = new Set(["foods", "food", "nigeria", "nig", "ltd", "limited", "plc", "industries", "industry", "global", "resource", "resources", "company", "co", "group", "international", "intl"]);

/**
 * The same product under different spellings ("Golden Penny Spread" by "Golden Penny Foods",
 * "Spread" by "Golden Penny Foods", and "Golden Penny Spread" with no brand): the words of brand
 * and name together, company words dropped, plus the pack size (fix plan P1-07).
 */
export function sameProductKey(p: Pick<CatalogueProduct, "name" | "storedName" | "brand" | "packSize">): string {
  const words = new Set(
    // The cleaned display name: "Bournvita 500g" and "Bournvita" are one product.
    normalize(`${p.brand} ${p.name}`)
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w && !COMPANY_WORDS.has(w)),
  );
  // Pack size left out: the same product in two sizes is one search result (Retest 1 P1-07:
  // ALGOR water twice, Milo five times).
  void p.packSize;
  return [...words].sort().join(" ");
}

/** Same product listed more than once (different barcodes for the same thing): keep the first (P1-07). */
function dedupe(list: CatalogueProduct[]): CatalogueProduct[] {
  const at = new Map<string, number>();
  const out: CatalogueProduct[] = [];
  for (const p of list) {
    // Kind left out too: a powder misfiled as a drink is still the same product.
    const key = sameProductKey(p);
    const i = at.get(key);
    if (i === undefined) {
      at.set(key, out.length);
      out.push(p);
      continue;
    }
    // Keep the better record in the first one's place (Retest 3: the Golden Morn kept had no
    // nutrition panel and read "Not enough data", while a complete one was dropped).
    const kept = out[i] as CatalogueProduct;
    if (betterRecord(p, kept)) out[i] = p;
  }
  return out;
}

const TRUST_RANK: Record<string, number> = { pack_checked: 3, auto_checked: 2, community: 1 };
/**
 * The Nigerian record first (fix list 2026-11-28 P0-3: "milo" kept the Australian Milo over the
 * Nigerian one), then a pack check, then the more complete record.
 */
function betterRecord(a: CatalogueProduct, b: CatalogueProduct): boolean {
  const na = a.origin === "nigeria" ? 1 : 0;
  const nb = b.origin === "nigeria" ? 1 : 0;
  if (na !== nb) return na > nb;
  const ta = TRUST_RANK[a.trust ?? ""] ?? 0;
  const tb = TRUST_RANK[b.trust ?? ""] ?? 0;
  if (ta !== tb) return ta > tb;
  return (a.completeness ?? 0) > (b.completeness ?? 0);
}

/** Searchable: named, filed in a category, not a duplicate (fix plan P1-05, P1-06, P1-07). */
function searchable(rows: CatalogueProduct[], limit: number): CatalogueProduct[] {
  return dedupe(rows.filter((p) => !p.junkName && p.categoryId !== "uncategorised")).slice(0, limit);
}
const ID_RE = /^[a-zA-Z0-9-]{2,80}$/;

export type ProductLookup = { product: CatalogueProduct } | { redirect: string } | null;

/** A visible product by id, or where it was merged to. */
export async function getProductById(id: string): Promise<ProductLookup> {
  if (!ID_RE.test(id)) return null;
  const db = await getDb();
  const [row] = await liveQuery(db).where(eq(schema.products.id, id)).limit(1);
  if (!row) return null;
  if (row.p.mergedIntoId) return { redirect: await finalMergeTarget(db, row.p.mergedIntoId) };
  if (row.p.status !== "verified" && row.p.status !== "unverified") return null;
  // Demo data doesn't exist outside tests (fix plan P0-06), not even by direct link.
  if (row.p.isDemo && !config.showDemo) return null;
  return { product: toProduct(row) };
}

/** Follows merge chains (a → b → c) with a hop limit. */
async function finalMergeTarget(db: Db, id: string): Promise<string> {
  let cur = id;
  for (let i = 0; i < 5; i++) {
    const [r] = await db.select({ next: schema.products.mergedIntoId }).from(schema.products).where(eq(schema.products.id, cur)).limit(1);
    if (!r?.next) break;
    cur = r.next;
  }
  return cur;
}

export async function getProduct(id: string): Promise<CatalogueProduct | null> {
  const r = await getProductById(id);
  if (!r) return null;
  if ("product" in r) return r.product;
  const again = await getProductById(r.redirect);
  return again && "product" in again ? again.product : null;
}

/**
 * Candidates for alternatives: live, same category, verified ones first (the rules engine
 * filters further and keeps unverified ones in their own, labelled tier).
 */
export async function categoryProducts(categoryId: string, opts: { verifiedOnly?: boolean; limit?: number } = {}): Promise<CatalogueProduct[]> {
  const db = await getDb();
  const rows = await liveQuery(db)
    .where(
      and(
        eq(schema.products.categoryId, categoryId),
        isNull(schema.products.mergedIntoId),
        visible(),
        opts.verifiedOnly ? eq(schema.products.status, "verified") : undefined,
      ),
    )
    .orderBy(sql`(${schema.products.status} = 'verified') desc`, asc(schema.productVersions.name))
    .limit(opts.limit ?? 300);
  // A record without a real name can't be offered as an option (fix plan P1-05).
  return rows.map(toProduct).filter((p) => !p.junkName);
}

/**
 * Learned neighbours of a product (product_neighbours, written nightly by the Python job; see
 * docs/recommender.md), at or above `minSimilarity`, nearest first. The same visibility and merge
 * filters as categoryProducts(): a neighbour that was merged, hidden or is demo data since the
 * job ran isn't returned. They are candidates only: the rules engine decides which may be offered.
 */
export async function neighbourProducts(productId: string, minSimilarity: number, limit = 50): Promise<{ product: CatalogueProduct; similarity: number }[]> {
  const db = await getDb();
  const near = await db
    .select({ id: schema.productNeighbours.neighbourId, similarity: schema.productNeighbours.similarity })
    .from(schema.productNeighbours)
    .where(and(eq(schema.productNeighbours.productId, productId), sql`${schema.productNeighbours.similarity} >= ${minSimilarity}`))
    .orderBy(asc(schema.productNeighbours.rank))
    .limit(Math.min(Math.max(limit, 1), 50));
  if (!near.length) return [];
  const similarity = new Map(near.map((n) => [n.id, n.similarity]));
  const rows = await liveQuery(db).where(and(inArray(schema.products.id, [...similarity.keys()]), isNull(schema.products.mergedIntoId), visible()));
  return rows
    .map(toProduct)
    .filter((p) => !p.junkName)
    .map((product) => ({ product, similarity: similarity.get(product.id) ?? 0 }))
    .sort((a, b) => b.similarity - a.similarity || a.product.id.localeCompare(b.product.id));
}

/**
 * Swaps for a sugary drink from any category (fix list 2026-11-28 P0-1): water, and drinks with
 * 0.5 g sugar per 100 ml or less. The rules engine decides which pass the person's checks.
 */
export async function swapCandidates(limit = 120): Promise<CatalogueProduct[]> {
  const db = await getDb();
  const rows = await liveQuery(db)
    .where(
      and(
        isNull(schema.products.mergedIntoId),
        visible(),
        eq(schema.productVersions.kind, "drink"),
        sql`(${schema.products.categoryId} = 'water' OR ${schema.productVersions.sugarsG} <= 0.5)`,
      ),
    )
    .orderBy(...NIGERIAN_FIRST, sql`(${schema.products.categoryId} = 'water') desc`, asc(schema.productVersions.name))
    .limit(limit);
  return rows.map(toProduct).filter((p) => !p.junkName);
}

/**
 * Search order (fix list 2026-11-28 P0-3): a Nigerian barcode (615…) first, then a NAFDAC number,
 * then a staff-checked record, then the name. "milo" showed the Australian Milo first.
 */
const NIGERIAN_FIRST = [
  sql`(${schema.products.barcode} LIKE '615%' AND length(${schema.products.barcode}) = 13) desc`,
  sql`(${schema.products.nafdac} IS NOT NULL AND ${schema.products.nafdac} <> '') desc`,
  sql`(${schema.products.status} = 'verified') desc`,
] as const;


/**
 * `withProducts`: only the categories a shopper can find something in (owner's working set of
 * 2026-12-29: an empty category isn't offered as a filter). Staff forms take the whole list, so a
 * new kind of product can still be filed. The rows stay: archived products and old versions name them.
 */
export async function listCategories(opts: { withProducts?: boolean } = {}) {
  const db = await getDb();
  // Alcohol isn't kept in the catalogue, so nobody is offered it as a category.
  const all = await db.select().from(schema.categories).where(ne(schema.categories.id, ALCOHOL)).orderBy(asc(schema.categories.name));
  if (!opts.withProducts) return all;
  const used = new Set(
    (await db.selectDistinct({ id: schema.products.categoryId }).from(schema.products).where(and(visible(), isNull(schema.products.mergedIntoId)))).map((r) => r.id),
  );
  return all.filter((c) => used.has(c.id));
}

export function searchTextFor(name: string, brand: string, categoryName: string): string {
  return normalize(`${name} ${brand} ${categoryName}`).slice(0, 500);
}

/**
 * What a search typed as a barcode found (task list after Retest 4, B2 to B5):
 * - suffix: the products whose barcode ends in these digits ("025517" finds Swan Water);
 * - mistyped: a full-length barcode whose check digit doesn't add up;
 * - missing: a valid barcode that NutriLens doesn't have (removed: taken out in the clean-up).
 */
export type BarcodeSearch =
  | { kind: "suffix"; digits: string }
  | { kind: "mistyped"; digits: string }
  | { kind: "missing"; gtin: string; removed: boolean };

/** Least digits that search the end of a barcode (B3): fewer match too many products. */
export const MIN_BARCODE_DIGITS = 6;

/**
 * The digits of a search typed as a barcode, or null: digits only, spaces and dashes allowed
 * ("6 151100 025517", "6151100-025517"), 6 to 14 of them (B2, B3).
 */
export function barcodeDigits(q: string): string | null {
  const t = q.trim();
  if (!/^[\d\s-]+$/.test(t)) return null;
  const d = t.replace(/[\s-]/g, "");
  return d.length >= MIN_BARCODE_DIGITS && d.length <= 14 ? d : null;
}

export interface SearchResult {
  /** Set when the search was a barcode (B2 to B5). */
  barcode?: BarcodeSearch;
  products: CatalogueProduct[];
  /** True when nothing matched closely and these are typo-tolerant guesses. */
  fuzzy: boolean;
  /** Matches that aren't sold in Nigeria, left out because the person didn't ask for them (P1-01). */
  foreignHidden?: number;
  /**
   * Set when nothing matched the name, but the words name a kind of food we file ("macaroni",
   * "dangote spaghetti"): these are the other products of that kind, not matches.
   */
  related?: { categoryId: string; categoryName: string };
}

export interface SearchOptions {
  /** Include products with no sign they are sold in Nigeria (fix plan P1-01: opt-in). */
  includeForeign?: boolean;
  /**
   * A full barcode we don't have is looked up outside (Foodinfo, Open Food Facts) as a scan is,
   * when this allows it (the caller's rate limit). Without it, it is reported missing (B4).
   */
  lookupOutside?: () => Promise<boolean>;
  /**
   * When no name matches, show the other products of the kind of food searched for (the search
   * pages). Off by default: a caller looking for the same product mustn't get a different one.
   */
  related?: boolean;
}

/**
 * The category a search names when it names a kind of food ("macaroni" is pasta, "sardines" is
 * canned fish), by the same name rules that file an import (categorise.ts). Null for a search
 * that names none, or a kind NutriLens doesn't file.
 */
export function kindOfFood(term: string): string | null {
  const guess = categorise({ name: term });
  return guess && guess.categoryId && guess.categoryId !== "uncategorised" ? guess.categoryId : null;
}

/**
 * Search by name, brand or barcode (F7). Postgres trigram similarity makes it typo-tolerant
 * ("indomie chiken" finds "Indomie Chicken"). Exact substring matches rank first.
 */
export async function searchProducts(q: string, categoryId?: string, limit = 20, opts: SearchOptions = {}): Promise<SearchResult> {
  const db = await getDb();
  const term = normalize(q).slice(0, 80);
  const cat = categoryId && /^[a-z0-9-]{2,60}$/.test(categoryId) ? categoryId : undefined;
  const live = and(isNull(schema.products.mergedIntoId), visible(), cat ? eq(schema.products.categoryId, cat) : undefined);
  const digitsOnly = barcodeDigits(q);
  if (digitsOnly) return searchBarcode(db, digitsOnly, live, limit, opts);
  // Over-fetch: unnamed, uncategorised, duplicate and (unless asked for) foreign records are
  // dropped after reading. "Sold in Nigeria" is decided in one place, toProduct (Retest 1 N4).
  const fetch = limit * 6;
  const order = [...NIGERIAN_FIRST, asc(schema.productVersions.name)] as const;
  const split = (rows: Awaited<ReturnType<ReturnType<typeof liveQuery>["where"]>>) => {
    const all = searchable(rows.map(toProduct), fetch);
    const shown = opts.includeForeign ? all : all.filter((p) => p.soldInNigeria);
    return { products: shown.slice(0, limit), foreignHidden: opts.includeForeign ? 0 : all.length - shown.length };
  };

  if (!term) {
    // Nothing typed (the first page a guest sees): products with a rating first. Live check
    // 2026-12-10: Browse opened with 20 products and 16 of them said "Not enough data". A full
    // panel and an ingredient list is what a rating needs; among those, Nigerian records first.
    const scoreable = sql`(${schema.productVersions.energyKcal} IS NOT NULL AND ${schema.productVersions.fatG} IS NOT NULL AND ${schema.productVersions.saturatesG} IS NOT NULL AND ${schema.productVersions.sugarsG} IS NOT NULL AND ${schema.productVersions.saltG} IS NOT NULL AND ${schema.productVersions.ingredientsText} <> '') desc`;
    const rows = await liveQuery(db).where(live).orderBy(scoreable, ...order).limit(fetch);
    return { ...split(rows), fuzzy: false };
  }
  const esc = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);
  const digits = term.replace(/\s/g, "");
  // Each name it goes by ("groundnut" is peanut), with spaces and hyphens ignored ("coca cola"
  // finds Coca-Cola), fix list 2026-11-28.
  const names = searchTerms(term);
  const matches = names.flatMap((t) => {
    const flat = squash(t);
    return [
      sql`${schema.products.searchText} LIKE ${`%${esc(t)}%`}`,
      ...(flat.length >= 4 ? [sql`regexp_replace(${schema.products.searchText}, '[^a-z0-9]+', '', 'g') LIKE ${`%${esc(flat)}%`}`] : []),
    ];
  });
  const exact = sql`(${sql.join([...matches, sql`${schema.products.barcode} = ${digits}`], sql` OR `)})`;
  // A barcode typed in full is an exact lookup: it is shown wherever it is sold.
  const isBarcode = /^\d{8,14}$/.test(digits);
  const rows = await liveQuery(db).where(and(live, exact)).orderBy(...order).limit(fetch);
  if (isBarcode) {
    const products = searchable(rows.map(toProduct), limit);
    if (products.length) return { products, fuzzy: false, foreignHidden: 0 };
  }
  const found = split(rows);
  if (found.products.length || found.foreignHidden) return { ...found, fuzzy: false };

  // Typo-tolerant ("indomi noodle"), but not so loose that "Dangote" finds Dano (fix plan P1-03).
  const score = sql<number>`word_similarity(${term}, ${schema.products.searchText})`;
  // One word must match closely ("Dangote" isn't Dano, "demo" isn't Demiller); a short one
  // more so. Several words stay forgiving ("chiken noodels" finds Chicken Instant Noodles).
  // Every word must match on its own (Retest 1 N6: "cocoa powder" found custard and milk
  // powders on "powder" alone). Short words are skipped; "chiken noodels" still finds
  // Chicken Instant Noodles.
  // Three-letter words count too, and must match almost exactly (Retest 3 N6: "power oil"
  // found the supplement "Power C 500" on "power" alone).
  const words = term.split(/\s+/).filter((w) => w.length >= 3);
  const each = (words.length ? words : [term]).map(
    (w) => sql`word_similarity(${w}, ${schema.products.searchText}) > ${w.length <= 3 ? 0.8 : w.length <= 5 ? 0.6 : 0.45}`,
  );
  const fuzzy = await liveQuery(db)
    .where(and(live, ...each))
    .orderBy(sql`${score} DESC`, asc(schema.productVersions.name))
    .limit(fetch);
  const close = split(fuzzy);
  if (close.products.length || close.foreignHidden || !opts.related || cat) return { ...close, fuzzy: true };

  // No such name at all (Nigerian food recognition, 2026-12-24: "macaroni" found nothing, with
  // ten kinds of pasta in the catalogue). The search still names a kind of food: show that kind,
  // said to be other products and not matches.
  const kind = kindOfFood(term);
  if (!kind) return { ...close, fuzzy: true };
  const others = await liveQuery(db)
    .where(and(live, eq(schema.products.categoryId, kind)))
    .orderBy(...order)
    .limit(fetch);
  const shown = split(others);
  const categoryName = others[0]?.c.name;
  if (!shown.products.length || !categoryName) return { ...close, fuzzy: true };
  return { ...shown, fuzzy: false, related: { categoryId: kind, categoryName } };
}

/**
 * A search typed as a barcode (B2 to B5). A barcode is shown wherever it is sold, and a category
 * filter still applies. In order: the barcode itself (EAN-13, EAN-8; UPC-A as EAN-13 with a
 * leading 0), then the end of a barcode, then what a scan would say: one digit mistyped, taken
 * out of NutriLens, found outside (imported, as a scan does), or not found.
 */
async function searchBarcode(db: Db, digits: string, live: ReturnType<typeof and>, limit: number, opts: SearchOptions): Promise<SearchResult> {
  const fullLength = [8, 12, 13, 14].includes(digits.length);
  const parsed = fullLength ? parseBarcode(digits) : null;
  if (parsed?.ok) {
    const exact = [...new Set([parsed.gtin, digits])];
    const rows = await liveQuery(db).where(and(live, inArray(schema.products.barcode, exact))).limit(limit);
    const products = searchable(rows.map(toProduct), limit);
    if (products.length) return { products, fuzzy: false, foreignHidden: 0 };
  }
  // The end of a barcode: the digits people read most easily on the pack (B3).
  const ends = await liveQuery(db)
    .where(and(live, sql`${schema.products.barcode} LIKE ${`%${digits}`}`))
    .orderBy(sql`(${schema.products.status} = 'verified') desc`, asc(schema.productVersions.name))
    .limit(limit * 6);
  const products = searchable(ends.map(toProduct), limit);
  if (products.length) return { products, fuzzy: false, foreignHidden: 0, barcode: { kind: "suffix", digits } };
  if (!fullLength || !parsed) return { products: [], fuzzy: false, foreignHidden: 0 };
  if (!parsed.ok) return { products: [], fuzzy: false, foreignHidden: 0, barcode: parsed.problem === "check_digit" ? { kind: "mistyped", digits } : undefined };
  // Taken out in the clean-up and not restored: say so, as the scan page does (B5).
  if (await isRemovedBarcode(db, parsed.gtin)) return { products: [], fuzzy: false, foreignHidden: 0, barcode: { kind: "missing", gtin: parsed.gtin, removed: true } };
  if (opts.lookupOutside && (await opts.lookupOutside())) {
    const found = await lookupBarcode(parsed.gtin);
    if (found) return { products: [found.product], fuzzy: false, foreignHidden: 0 };
  }
  return { products: [], fuzzy: false, foreignHidden: 0, barcode: { kind: "missing", gtin: parsed.gtin, removed: false } };
}

/** True when this barcode was taken out of the catalogue and not restored (scan pages, B5). */
export async function barcodeRemoved(gtin: string): Promise<boolean> {
  return isRemovedBarcode(await getDb(), gtin);
}

// ---------------------------------------------------------------- barcode lookup (F6)

export type LookupOutcome = "hit" | "off_hit" | "miss";

async function countLookup(db: Db, outcome: LookupOutcome | "invalid") {
  const day = new Date().toISOString().slice(0, 10);
  await db
    .insert(schema.lookupStats)
    .values({ day, outcome, count: 1 })
    .onConflictDoUpdate({ target: [schema.lookupStats.day, schema.lookupStats.outcome], set: { count: sql`${schema.lookupStats.count} + 1` } });
}

export async function recordInvalidBarcode() {
  await countLookup(await getDb(), "invalid");
}

async function byBarcode(db: Db, gtin: string): Promise<CatalogueProduct | null> {
  const [row] = await liveQuery(db)
    .where(and(eq(schema.products.barcode, gtin), isNull(schema.products.mergedIntoId), visible()))
    .limit(1);
  if (row) return toProduct(row);
  // A merged duplicate may still hold the barcode: follow the merge.
  const [merged] = await db
    .select({ into: schema.products.mergedIntoId })
    .from(schema.products)
    .where(and(eq(schema.products.barcode, gtin), isNotNull(schema.products.mergedIntoId)))
    .limit(1);
  return merged?.into ? getProduct(merged.into) : null;
}

/**
 * Barcode → product: our catalogue first, then Foodinfo (if licensed and FOODINFO_LOOKUP=1), then
 * Open Food Facts (both imported as unverified),
 * otherwise "not found" (and the barcode goes on the seeding to-do list).
 */
export async function lookupBarcode(gtin: string): Promise<{ product: CatalogueProduct; outcome: LookupOutcome } | null> {
  const db = await getDb();
  const own = await byBarcode(db, gtin);
  if (own) {
    await countLookup(db, "hit");
    return { product: own, outcome: "hit" };
  }

  // Removed in the clean-up of 2026-11-26: never re-imported from outside, so the shopper sees
  // "We don't have this product yet" (read the pack) and can add it with photos.
  if (await isRemovedBarcode(db, gtin)) {
    await countLookup(db, "miss");
    return null;
  }

  // Foodinfo first (Nigerian label and NAFDAC data), when licensed and switched on for scans.
  // Counted as "off_hit", which means "found in an outside database" (OFF or Foodinfo).
  const fi = foodinfoSettings();
  if (fi.enabled && fi.lookup && !config.libraryOnly) {
    const r = await importFoodinfoBarcode(db, gtin, fi);
    if (r.result === "added" || r.result === "exists") {
      const product = await byBarcode(db, gtin);
      if (product) {
        await countLookup(db, "off_hit");
        return { product, outcome: "off_hit" };
      }
    }
  }

  const [miss] = await db.select().from(schema.lookupMisses).where(eq(schema.lookupMisses.barcode, gtin)).limit(1);
  const recentlyChecked = miss?.offCheckedAt && Date.now() - miss.offCheckedAt.getTime() < config.off.missTtlSec * 1000;
  // Only a definite "OFF doesn't have it" is remembered. A timeout or outage is not, so the
  // next scan asks again instead of reporting "not found" for a day.
  let offSaidNo = false;
  if (config.off.auto && !recentlyChecked) {
    const off = await fetchOff(gtin);
    if (off === "absent") offSaidNo = true;
    else if (off !== "error") {
      const product = await importOff(db, off);
      if (product) {
        await countLookup(db, "off_hit");
        return { product, outcome: "off_hit" };
      }
    }
  }

  await db
    .insert(schema.lookupMisses)
    .values({ barcode: gtin, offCheckedAt: offSaidNo ? new Date() : null })
    .onConflictDoUpdate({
      target: schema.lookupMisses.barcode,
      set: {
        count: sql`${schema.lookupMisses.count} + 1`,
        lastAt: new Date(),
        ...(offSaidNo ? { offCheckedAt: new Date() } : {}),
      },
    });
  await countLookup(db, "miss");
  return null;
}

/** For /admin/off: how many snapshot products are already in the catalogue. No personal data. */
export async function snapshotStatus(): Promise<{ total: number; inCatalogue: number }> {
  const { snapshotEntries } = await import("./popular-seed");
  const entries = snapshotEntries();
  const db = await getDb();
  let inCatalogue = 0;
  for (let i = 0; i < entries.length; i += 500) {
    const chunk = entries.slice(i, i + 500).map(({ e }) => e.gtin);
    inCatalogue += (await db.select({ b: schema.products.barcode }).from(schema.products).where(inArray(schema.products.barcode, chunk))).length;
  }
  return { total: entries.length, inCatalogue };
}

/** Adds every snapshot product not yet in the catalogue (idempotent). Callers check the admin role. */
export async function seedSnapshotsNow(): Promise<number> {
  const { seedPopularProducts } = await import("./popular-seed");
  return seedPopularProducts(await getDb());
}

export type OffImportResult = { result: "added" | "exists"; productId: string } | { result: "absent" | "error" };

/**
 * Staff import of one barcode from OFF (/admin/off). Unlike a shopper's lookup it isn't
 * counted in lookup stats (so the not-found rate stays honest) and ignores the 24-hour miss
 * memory. The product is stored unverified, like any OFF import; staff then complete and verify
 * it in the editor, which needs a second reviewer.
 */
export async function importFromOff(gtin: string): Promise<OffImportResult> {
  const db = await getDb();
  const own = await byBarcode(db, gtin);
  if (own) return { result: "exists", productId: own.id };
  const off = await fetchOff(gtin);
  if (off === "absent" || off === "error") return { result: off };
  const product = await importOff(db, off);
  if (!product) return { result: "error" };
  await db.delete(schema.lookupMisses).where(eq(schema.lookupMisses.barcode, gtin));
  return { result: "added", productId: product.id };
}

/**
 * One request to OFF: 4 s timeout, generic User-Agent (never personal data), fails closed.
 * "absent": OFF answered and has no usable product. "error": no answer we can trust (timeout,
 * outage, rate limit, garbled reply), so the miss isn't remembered.
 */
async function fetchOff(gtin: string): Promise<OffImport | "absent" | "error"> {
  try {
    const url = `${config.off.baseUrl}/api/v2/product/${gtin}.json?fields=${OFF_FIELDS}`;
    const res = await fetch(url, {
      headers: { "User-Agent": "NutriLens/0.1 (packaged-food lookup; Nigeria)", Accept: "application/json" },
      signal: AbortSignal.timeout(4000),
      cache: "no-store",
    });
    if (res.status === 404) return "absent";
    if (!res.ok) return "error";
    const text = await res.text();
    if (text.length > 500_000) return "absent";
    return mapOffProduct(gtin, JSON.parse(text), "https://world.openfoodfacts.org") ?? "absent";
  } catch {
    return "error";
  }
}

/** Stores an OFF product as unverified, with a live version (no reviewer needed: it is never recommended). */
async function importOff(db: Db, off: OffImport): Promise<CatalogueProduct | null> {
  await storeExternalProduct(db, off, "off");
  return byBarcode(db, off.gtin);
}

// ---------------------------------------------------------------- dev/test seed

const DEMO_BARCODES: Record<string, string> = {
  noodles: "2000000000015",
  noodlesB: "2000000000022",
  noodlesC: "2000000000039",
  malt: "2000000000046",
  maltB: "2000000000053",
  maltC: "2000000000060",
};

/** Seeds the prototype's demo products (dev and e2e only). Idempotent. */
export async function seedDemoCatalogue(db: Db): Promise<void> {
  if (!config.seedDemo) return;
  const [exists] = await db.select({ id: schema.products.id }).from(schema.products).where(eq(schema.products.id, "noodles")).limit(1);
  if (exists) return;
  const cats = new Map((await db.select().from(schema.categories)).map((c) => [c.id, c.name]));
  await db.transaction(async (tx) => {
    for (const p of DEMO_PRODUCTS as readonly Product[]) {
      const categoryName = cats.get(p.categoryId) ?? p.categoryName;
      await tx.insert(schema.products).values({
        id: p.id,
        barcode: DEMO_BARCODES[p.id] ?? null,
        status: p.verified ? "verified" : "unverified",
        source: "nutrilens",
        categoryId: p.categoryId,
        searchText: searchTextFor(p.name, p.brand, categoryName),
        isDemo: true,
      });
      const [v] = await tx
        .insert(schema.productVersions)
        .values({
          productId: p.id,
          versionNo: 1,
          status: "live",
          categoryId: p.categoryId,
          kind: p.kind,
          name: p.name,
          brand: p.brand,
          packSize: p.packSize,
          ingredientsText: p.ingredients.join(", "),
          mayContain: p.mayContain,
          labelBasis: p.kind === "drink" ? "100ml" : "100g",
          label: {},
          energyKcal: p.nutr.energy_kcal,
          fatG: p.nutr.fat_g,
          saturatesG: p.nutr.saturates_g,
          sugarsG: p.nutr.sugars_g,
          saltG: p.nutr.salt_g,
          notes: ["Demo data."],
          completeness: p.completeness,
          verifies: p.verified,
          needsSecondReview: false,
          source: "seed",
        })
        .returning({ id: schema.productVersions.id });
      await tx.update(schema.products).set({ currentVersionId: v!.id }).where(eq(schema.products.id, p.id));
    }
  });
}

/** Ids that exist and are visible (for guest-history merge). */
export async function existingProductIds(ids: readonly string[]): Promise<Set<string>> {
  const clean = ids.filter((id) => ID_RE.test(id));
  if (!clean.length) return new Set();
  const db = await getDb();
  const rows = await db
    .select({ id: schema.products.id })
    .from(schema.products)
    .where(and(inArray(schema.products.id, clean), isNull(schema.products.mergedIntoId), visible()));
  return new Set(rows.map((r) => r.id));
}
