import {
  assess,
  foreignIngredientLanguage,
  generalLabel,
  isPersonal,
  isUnchecked,
  joinPrecautions,
  matchLabel,
  notAssessed,
  notAssessedText,
  parseIngredients,
  plausibilityIssues,
  type Assessment,
  type Evidence,
  type HealthNeeds,
  type Nutrients,
  type RulesConfig,
} from "@nutrilens/rules";
import type { CatalogueProduct } from "./catalogue-types";

/**
 * Estimated ratings (owner's decision, 2026-12-27: every product gets a rating for the person's
 * profile, even when its record is thin). Pure; unit-tested.
 *
 * Where the record is too thin for a rating, the gaps are filled with what was found about the
 * product on the web (product-research.ts), then with what is usual for that kind of food in the
 * catalogue. The SAME rules engine then checks the result against the person's allergies and
 * conditions, here on our server: their profile is never part of the web search.
 *
 * What an estimate may never do:
 * - pass an allergy check. When the record has no ingredient list to check, the answer is
 *   "Check the pack first" at best, whatever the web says. A find can only make it stricter;
 * - call a product a good match from what is usual for its kind: that needs figures for the
 *   product itself;
 * - replace a rating worked out from the product's own record.
 */

export interface Research {
  /** The product, or one like it, could be described. */
  found: boolean;
  /** "product": pages about this product. "similar": pages about products like it. "knowledge": no page, only what the AI knows. */
  basis: "product" | "similar" | "knowledge";
  name: string | null;
  brand: string | null;
  kind: "food" | "drink" | null;
  ingredientsText: string;
  /** Allergens it is said to contain. */
  contains: string;
  mayContain: string;
  /** Per 100 g or ml. */
  nutr: Nutrients;
  /** One or two sentences on what it is. */
  about: string;
  /** A recall or a safety notice, only with the page it came from. */
  notice: { text: string; url: string } | null;
  sources: { url: string; title: string }[];
  model: string;
  /** ISO time of the search. */
  at: string;
}

/** What is usual for a kind of food: the middle value of the products in the catalogue. */
export interface Typical {
  categoryId: string;
  categoryName: string;
  kind: "food" | "drink";
  nutr: Nutrients;
  /** How many products it is worked out from. */
  count: number;
}

export type EstimateLabel =
  | "Not suitable"
  | "Likely not suitable"
  | "Check the pack first"
  | "Caution"
  | "Good match"
  | "Moderate match"
  | "Poor match"
  | "Good"
  | "Fair"
  | "Poor"
  | "Not rated";

export interface Estimate {
  label: EstimateLabel;
  tone: "good" | "warn" | "bad" | "neutral";
  /** Null when no figure should lead (an allergy that couldn't be checked, too little known). */
  score: number | null;
  reasons: string[];
  /** Their allergies or avoid words could not be checked against an ingredient list. */
  mustCheck: boolean;
  /** Where the missing facts came from. */
  from: "product" | "similar" | "knowledge" | "typical" | "name";
}

const NUTRIENTS = ["energy_kcal", "fat_g", "saturates_g", "sugars_g", "salt_g"] as const satisfies readonly (keyof Nutrients)[];
const EMPTY: Nutrients = { energy_kcal: null, fat_g: null, saturates_g: null, sugars_g: null, salt_g: null };
const DIETS: ReadonlySet<string> = new Set(["halal", "vegetarian", "vegan"]);

/** An estimate not made from the product's own figures stays below "Good match" (75). */
export const INDIRECT_MAX = 74;

/** Reasons that count against a product, in the order they are shown. */
const AGAINST: readonly Evidence["code"][] = ["allergen", "custom_avoid", "intolerance", "trace", "possible", "ingredient", "high"];
const AVOID: ReadonlySet<Evidence["code"]> = new Set(["allergen", "custom_avoid", "intolerance", "trace", "possible"]);

/** True when the record alone gave no rating, so an estimate is shown. */
export function needsEstimate(a: Pick<Assessment, "status">): boolean {
  return a.status === "insufficient";
}

const has = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

interface Filled {
  product: CatalogueProduct;
  webFigures: boolean;
  typicalFigures: boolean;
  webList: boolean;
}

/** The record with its gaps filled. What the record says always stays, unless it can't be right. */
export function fillGaps(p: CatalogueProduct, base: Pick<Assessment, "underReview">, research: Research | null, typical: Typical | null): Filled {
  const web = research?.found ? research : null;
  const readable = p.ingredients.length > 0 && !foreignIngredientLanguage(p.ingredients);
  const parsed = !readable && web?.ingredientsText.trim() ? parseIngredients(web.ingredientsText) : null;
  const webList = !!parsed?.items.length;
  // Values that can't be right are set aside, not averaged with anything.
  const own: Nutrients = base.underReview ? EMPTY : p.nutr;
  const start: CatalogueProduct = {
    ...p,
    ingredients: webList ? parsed!.items.map((i) => i.text) : p.ingredients,
    allergyAdvice: [p.allergyAdvice, web?.contains, parsed?.advice].filter(Boolean).join(". "),
    mayContain: joinPrecautions(p.mayContain, joinPrecautions(web?.mayContain ?? "", parsed?.mayContain ?? "")),
    nutr: { ...own },
    ...(base.underReview ? { carbs_g: null, protein_g: null, fibre_g: null, extra: {} } : {}),
    dataIssues: [],
    allergensReviewed: false,
  };
  const fill = (into: CatalogueProduct, from: Nutrients) => {
    const nutr = { ...into.nutr };
    let used = false;
    for (const k of NUTRIENTS)
      if (!has(nutr[k]) && has(from[k])) {
        nutr[k] = from[k];
        used = true;
      }
    return { product: { ...into, nutr }, used };
  };
  let product = start;
  let webFigures = false;
  if (web) {
    const r = fill(product, web.nutr);
    // Figures that don't add up with the record are dropped, all of them.
    if (r.used && !plausibilityIssues(r.product, []).length) {
      product = r.product;
      webFigures = true;
    }
  }
  let typicalFigures = false;
  if (typical && typical.kind === product.kind) {
    const r = fill(product, typical.nutr);
    if (r.used && !plausibilityIssues(r.product, []).length) {
      product = r.product;
      typicalFigures = true;
    }
  }
  return { product, webFigures, typicalFigures, webList };
}

/** The rules engine's sentence, said about information that didn't come from the product's record. */
function asReported(text: string, basis: Research["basis"]): string {
  const said = basis === "product" ? "Information found online says this product contains" : "Products like this usually contain";
  return text
    .replace(/This product contains it\b/, basis === "product" ? "Information found online says this product contains it" : "Products like this usually contain it")
    .replace(/This product contains/, said)
    .replace(/The label says/, basis === "product" ? "Information found online says" : "Products like this often say")
    .replace(/so it isn't suitable for you/, "so treat it as not suitable for you");
}

const toneOf = (score: number): Estimate["tone"] => (score >= 75 ? "good" : score >= 50 ? "warn" : "bad");
const word = (score: number) => (score >= 75 ? "well" : score >= 50 ? "moderately" : "poorly");

/** An estimated rating for these needs. `base`: the rules engine's result from the record alone. */
export function estimateRating(p: CatalogueProduct, base: Assessment, needs: HealthNeeds, rules: RulesConfig, research: Research | null, typical: Typical | null): Estimate {
  const web = research?.found ? research : null;
  const { product, webFigures, typicalFigures, webList } = fillGaps(p, base, research, typical);
  const from: Estimate["from"] = web && (webFigures || webList || web.contains) ? web.basis : typicalFigures ? "typical" : "name";
  const a = assess(product, needs, rules);
  // Not rated, unless what was found says it isn't for this person (an allergen in a formula).
  const outside = notAssessed(product);
  if (outside && a.status !== "not_suitable") return { label: "Not rated", tone: "neutral", score: null, reasons: [notAssessedText(outside)], mustCheck: isUnchecked(base), from };

  const before = new Set(base.evidence.map((e) => e.text));
  const reasons = [...a.evidence]
    .filter((e) => AGAINST.includes(e.code))
    .sort((x, y) => AGAINST.indexOf(x.code) - AGAINST.indexOf(y.code))
    .map((e) => {
      if (before.has(e.text)) return e.text;
      if (e.code === "high") return typicalFigures ? `Usual for this kind of food: ${e.text}` : webFigures ? `From information found online: ${e.text}` : e.text;
      return web ? asReported(e.text, web.basis) : e.text;
    })
    .slice(0, 5);

  // The allergy rule: nothing found anywhere stands in for an ingredient list on the record.
  const mustCheck = isUnchecked(base);
  const direct = !typicalFigures && (!web || web.basis === "product" || (!webFigures && !webList));
  const cap = (s: number) => (direct ? s : Math.min(s, INDIRECT_MAX));

  if (a.status === "not_suitable") {
    const known = base.evidence.some((e) => (e.code === "allergen" || e.code === "custom_avoid") && a.evidence.some((x) => x.text === e.text));
    return { label: known ? "Not suitable" : "Likely not suitable", tone: "bad", score: null, reasons, mustCheck, from };
  }
  if (mustCheck) {
    // What can still be said: the nutrition, apart from what couldn't be checked.
    const n = assess(product, { ...needs, sensitivities: [], customAvoid: [], conditions: needs.conditions.filter((c) => !DIETS.has(c)) }, rules);
    const lead = "We don't have a confirmed ingredient list to check against your allergies, your diet and the things you avoid. Read the ingredients and the “may contain” line before you have it.";
    const nutrition = n.score !== null ? [`On nutrition alone it would rate ${word(cap(n.score))} (about ${cap(n.score)}%).`] : [];
    return { label: "Check the pack first", tone: "warn", score: null, reasons: [lead, ...nutrition, ...reasons], mustCheck, from };
  }
  if (a.status === "caution") return { label: "Caution", tone: "warn", score: a.score === null ? null : cap(a.score), reasons, mustCheck, from };
  if (a.status === "scored" && a.score !== null) {
    const score = cap(a.score);
    const label = isPersonal(needs) ? matchLabel({ ...a, score }) : generalLabel(score);
    return { label: label as EstimateLabel, tone: toneOf(score), score, reasons, mustCheck, from };
  }
  return {
    label: "Caution",
    tone: "warn",
    score: null,
    reasons: ["Too little is known about this product to put a figure on it, so be careful: read the ingredients and the nutrition table.", ...reasons],
    mustCheck,
    from,
  };
}

/** Which need a reason is about: its first sentence ("Your health profile says you have a milk allergy."). */
const about = (e: Evidence) => /^[^.]*\./.exec(e.text)?.[0] ?? e.text;

/**
 * For a product that HAS a rating: what the web says it contains that this person avoids and the
 * record doesn't mention (a changed recipe, a gap in the record). Only from pages about this very
 * product, and only ever a warning: it never improves a rating.
 */
export function webWarnings(p: CatalogueProduct, base: Assessment, needs: HealthNeeds, rules: RulesConfig, research: Research | null): string[] {
  if (!research?.found || research.basis !== "product" || base.status === "not_assessed") return [];
  const read = parseIngredients(research.ingredientsText);
  const a = assess(
    {
      ...p,
      ingredients: [...p.ingredients, ...read.items.map((i) => i.text)],
      allergyAdvice: [p.allergyAdvice, research.contains, read.advice].filter(Boolean).join(". "),
      mayContain: joinPrecautions(p.mayContain, joinPrecautions(research.mayContain, read.mayContain)),
    },
    needs,
    rules,
  );
  const known = new Set(base.evidence.filter((e) => AVOID.has(e.code)).map(about));
  return a.evidence.filter((e) => AVOID.has(e.code) && e.code !== "possible" && !known.has(about(e))).map((e) => asReported(e.text, "product"));
}

/** Where the estimate comes from, in a sentence. */
export function estimateSource(e: Estimate, typical: Typical | null): string {
  switch (e.from) {
    case "product":
      return "Worked out from information found online about this product.";
    case "similar":
      return "Worked out from information found online about products like this one.";
    case "knowledge":
      return "Nothing reliable was found online, so this uses what AI knows about this kind of product.";
    case "typical":
      return `Worked out from what is usual for ${typical!.categoryName.toLowerCase()}: ${typical!.count} products in NutriLens.`;
    case "name":
      return "Worked out from the little we know about this product.";
  }
}
