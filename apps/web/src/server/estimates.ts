import "server-only";
import { assess, NO_NEEDS, notAssessed, type HealthNeeds, type Nutrients, type RulesConfig } from "@nutrilens/rules";
import type { CatalogueProduct } from "@/lib/catalogue-types";
import { estimateRating, needsEstimate, type Estimate, type Research, type Typical } from "@/lib/estimate";
import { categoryProducts, kindOfFood } from "./catalogue";
import { ALCOHOL, isAlcohol } from "./categorise";
import { provisionalProduct } from "./label-check";
import { knownResearch, researchKey, targetOf } from "./product-research";
import { Lru } from "./result-cache";

/** What the estimates (lib/estimate.ts) need from the catalogue: what is usual for a kind of food, and ratings for a list. */

/** Fewer values than this say nothing about what is usual. */
const MIN_VALUES = 3;
const KEEP_MS = 10 * 60_000;

const g = globalThis as unknown as { __nlTypical?: Lru<{ at: number; value: Typical | null }> };
const cache = (g.__nlTypical ??= new Lru(200));

function median(values: number[]): number | null {
  if (values.length < MIN_VALUES) return null;
  const v = [...values].sort((a, b) => a - b);
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid]! : Math.round(((v[mid - 1]! + v[mid]!) / 2) * 100) / 100;
}

/** The middle values of a category. `kind` null: whichever the category mostly holds. */
export async function typicalOf(categoryId: string, kind: "food" | "drink" | null): Promise<Typical | null> {
  if (categoryId === "uncategorised") return null;
  const key = `${categoryId}|${kind ?? "any"}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.value;
  const all = (await categoryProducts(categoryId).catch(() => [])).filter((p) => !p.dataIssues?.length);
  const drinks = all.filter((p) => p.kind === "drink").length;
  const which = kind ?? (drinks > all.length / 2 ? "drink" : "food");
  const same = all.filter((p) => p.kind === which);
  const of = (k: keyof Nutrients) => median(same.map((p) => p.nutr[k]).filter((v): v is number => typeof v === "number"));
  const nutr: Nutrients = { energy_kcal: of("energy_kcal"), fat_g: of("fat_g"), saturates_g: of("saturates_g"), sugars_g: of("sugars_g"), salt_g: of("salt_g") };
  const value = same.length && Object.values(nutr).some((v) => v !== null) ? { categoryId, categoryName: same[0]!.categoryName, kind: which, nutr, count: same.length } : null;
  cache.set(key, { at: Date.now(), value });
  return value;
}

/** What is usual for this product's kind; an uncategorised one goes by its name. */
export async function typicalFor(p: Pick<CatalogueProduct, "categoryId" | "kind" | "name">): Promise<Typical | null> {
  const categoryId = p.categoryId === "uncategorised" ? kindOfFood(p.name) : p.categoryId;
  return categoryId ? typicalOf(categoryId, p.kind) : null;
}

/**
 * Estimated ratings for the products of a list that have none of their own, by id. Uses searches
 * already made and never starts one: a list of twenty would be twenty.
 */
export async function estimatesFor(products: readonly CatalogueProduct[], needs: HealthNeeds | undefined, rules: RulesConfig): Promise<Map<string, Estimate>> {
  const wanted = products.map((p) => ({ p, base: assess(p, needs ?? NO_NEEDS, rules) })).filter((x) => needsEstimate(x.base));
  const out = new Map<string, Estimate>();
  if (!wanted.length) return out;
  const keys = new Map(wanted.map(({ p }) => [p.id, researchKey(targetOf(p))]));
  const known = await knownResearch([...keys.values()].filter((k): k is string => !!k));
  for (const { p, base } of wanted) out.set(p.id, estimateRating(p, base, needs ?? NO_NEEDS, rules, known.get(keys.get(p.id) ?? "") ?? null, await typicalFor(p)));
  return out;
}

/** A product NutriLens has no record of, by the name it was given: nothing on it is a fact yet. */
export async function unlistedByName(name: string | null, research: Research | null = null): Promise<{ product: CatalogueProduct; typical: Typical | null }> {
  const called = name ?? research?.name ?? "A product NutriLens doesn't have";
  const built = provisionalProduct({ name: called.slice(0, 120), brand: "Not known" });
  const plain = built.ok ? built.product : (provisionalProduct({ name: "A product NutriLens doesn't have", brand: "Not known" }) as { ok: true; product: CatalogueProduct }).product;
  // A beer whose name doesn't say so ("Trophy"): what the search says it is.
  const categoryId = kindOfFood(called) ?? (research?.found && research.basis === "product" && isAlcohol({ name: research.about }) ? ALCOHOL : null);
  const typical = categoryId && !notAssessed({ categoryId }) ? await typicalOf(categoryId, research?.kind ?? null) : null;
  const product: CatalogueProduct = {
    ...plain,
    id: "unlisted",
    kind: research?.kind ?? typical?.kind ?? plain.kind,
    categoryId: categoryId ?? plain.categoryId,
    categoryName: typical?.categoryName ?? "Not known",
    notes: [],
  };
  return { product, typical };
}
