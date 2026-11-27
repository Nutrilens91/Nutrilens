import { notAssessed } from "./scope";
import { assess, band, formatNutrient, hasValue, matchLabel, NUTRIENT_LABEL, unitFor, weightsFor } from "./assess";
import { DEFAULT_RULES } from "./config";
import { foreignIngredientLanguage } from "./language";
import { normalize } from "./lexicon";
import { SIGNAL_REASON } from "./signals";
import { CARB_BANDS } from "./extended";
import { portionFor, portionView } from "./portion";
import type { Alternative, Assessment, ConditionId, EvidenceCode, HealthNeeds, NutrientKey, Product, RulesConfig, Weights } from "./types";
import { NO_NEEDS } from "./types";

/**
 * Better options in the same category.
 *
 * Integrity rule (loophole C1): this module receives products only. It has no access to
 * offers, prices or commission, so commercial data cannot influence the ranking. Offers are
 * joined to the result afterwards by the caller.
 *
 * One pipeline, `recommend()`, with four stages. Each stage only removes candidates, and the
 * count left after each is reported (`funnel`), so an empty result can say why it is empty.
 *
 * 1. Pool: same category, same kind (food or drink), not the scanned product itself.
 * 2. Usable: near-complete data and an ingredient list on record that we can read (English).
 *    Never recommend a product whose ingredients nobody has seen.
 * 3. Passes checks: the person's allergy, intolerance, avoid-word and condition checks
 *    (status Scored; a Caution product is never an option).
 * 4. Good enough and better (rules 2026.11.6):
 *    - at least a Moderate match (MIN_ALTERNATIVE_SCORE). Before, a Not suitable or Not enough
 *      data product counted as 0, so a Poor match (30) was shown as a "healthier option" (audit H3);
 *    - beats the scanned product's personal score by the margin;
 *    - not worse for everyone (general score at least the scanned product's), so a gain on the
 *      person's priority nutrient can't hide a loss elsewhere (audit H2).
 *
 * What is left is ranked by personal score only. Equal scores are ordered by general score,
 * then by how alike the names are (the chicken noodles before the beef ones), then by id.
 * Verified products and products staff haven't checked yet are returned as separate tiers.
 */
export const MIN_ALTERNATIVE_SCORE = 50;

/** The unverified tier has the same bar; the caller must say they aren't verified. */
export const UNVERIFIED_MIN_SCORE = MIN_ALTERNATIVE_SCORE;

/** A result at or above this (a Good match with status Scored) isn't offered other options. */
export const GOOD_MATCH_SCORE = 75;

/** True when the result isn't a Good match, so better options (and tips) are worth showing. */
export function wantsBetterOption(a: Pick<Assessment, "status" | "score">): boolean {
  // A kind of product NutriLens doesn't rate has nothing to be better than.
  if (a.status === "not_assessed") return false;
  return a.status !== "scored" || (a.score ?? 0) < GOOD_MATCH_SCORE;
}

/**
 * Why there are no options, in pipeline order:
 * - no_category: the scanned product isn't in a category, so there is nothing to compare it with;
 * - no_candidates: it is the only product of its kind in the category;
 * - no_usable_data: the others lack ingredients or nutrition data (or the list isn't in English);
 * - none_pass_checks: none of the usable ones passes the person's checks;
 * - none_good_enough: none of those is at least a Moderate match;
 * - none_better: some are, but none is clearly better than the scanned product;
 * - unverified_only: some are better, but none is verified and the unverified tier wasn't asked for.
 */
export type NoOptionsReason =
  | "no_category"
  | "no_candidates"
  | "no_usable_data"
  /** The product is of a kind NutriLens doesn't rate (scope.ts): nothing is compared. */
  | "not_assessed"
  | "none_pass_checks"
  | "none_good_enough"
  | "none_better"
  | "unverified_only";

/** Candidates left after each stage. */
export interface RecommendationFunnel {
  pool: number;
  usable: number;
  passChecks: number;
  goodEnough: number;
  better: number;
}

export interface Recommendation {
  /** Reviewed by NutriLens staff. */
  verified: Alternative[];
  /** Not yet checked by staff: always label them and tell the person to read the pack. */
  unverified: Alternative[];
  /** Set when both lists are empty. */
  empty: NoOptionsReason | null;
  funnel: RecommendationFunnel;
}

export interface RecommendOptions {
  /** Most options returned over both tiers (default 3). Verified ones come first. */
  limit?: number;
  /** Fill the places verified products leave with unverified ones (default true). */
  includeUnverified?: boolean;
}

/** The category id for products nobody has filed yet (see label.ts completenessOf). */
const UNCATEGORISED = "uncategorised";

/** Evidence that comes from the allergy, intolerance and avoid-word checks. */
const SENSITIVITY_CODES: ReadonlySet<EvidenceCode> = new Set(["allergen", "custom_avoid", "intolerance", "trace", "possible"]);

interface Ranked {
  product: Product;
  assessment: Assessment;
  general: number | null;
  likeness: number;
}

export function recommend(
  product: Product,
  candidates: readonly Product[],
  needs: HealthNeeds,
  rules: RulesConfig = DEFAULT_RULES,
  options: RecommendOptions = {},
): Recommendation {
  const limit = Math.max(0, Math.floor(options.limit ?? 3));
  const includeUnverified = options.includeUnverified ?? true;
  const funnel: RecommendationFunnel = { pool: 0, usable: 0, passChecks: 0, goodEnough: 0, better: 0 };
  const none = (empty: NoOptionsReason): Recommendation => ({ verified: [], unverified: [], empty, funnel });
  if (!product.categoryId || product.categoryId === UNCATEGORISED) return none("no_category");
  if (notAssessed(product)) return none("not_assessed");

  // 1. Pool. A powder (per 100 g) and a ready-to-drink product (per 100 ml) can't be compared.
  // Demo and seed records are never offered (fix plan P0-06).
  // Not sold in Nigeria: never an option, however good (Retest 1 N4).
  const pool = candidates.filter(
    (q) => q.categoryId === product.categoryId && q.kind === product.kind && q.id !== product.id && !q.demo && q.soldInNigeria !== false,
  );
  funnel.pool = pool.length;
  if (!pool.length) return none("no_candidates");

  // 2. Usable data.
  const usable = pool.filter(
    (q) => q.completeness >= rules.alternativeMinCompleteness && q.ingredients.length > 0 && !foreignIngredientLanguage(q.ingredients),
  );
  funnel.usable = usable.length;
  if (!usable.length) return none("no_usable_data");

  // 3. Passes the person's checks: status Scored (so not Caution, not under review, not of
  // unconfirmed origin) and every limit of every condition they declared (fix plan P0-02:
  // Lucozade and Sprite were offered to someone with diabetes because they beat Coca-Cola).
  const passing = usable
    .map((q) => ({ product: q, assessment: assess(q, needs, rules) }))
    .filter((x) => x.assessment.status === "scored" && x.assessment.score !== null && !x.assessment.underReview && passesConditionLimits(x.product, needs, rules));
  funnel.passChecks = passing.length;
  if (!passing.length) return none("none_pass_checks");

  // 4. Good enough, and better than the scanned product.
  const good = passing.filter((x) => (x.assessment.score ?? 0) >= MIN_ALTERNATIVE_SCORE);
  funnel.goodEnough = good.length;
  if (!good.length) return none("none_good_enough");

  const base = assess(product, needs, rules);
  // A Caution product (a trace, a possible source, a potassium salt…) is improved on by anything
  // that passes the person's checks: asking for 10 more points left a Caution 94 with no options
  // at all (re-audit R11). The general-score rule below still keeps worse products out.
  const baseScore = base.status === "caution" ? 0 : (base.score ?? 0);
  const baseGeneral = assess(product, NO_NEEDS, rules).score;
  const words = nameWords(product);
  const better: Ranked[] = [];
  for (const x of good) {
    if ((x.assessment.score ?? 0) < baseScore + rules.alternativeMargin) continue;
    const general = assess(x.product, NO_NEEDS, rules).score;
    // Only meaningful when the scanned product has a personal score to improve on. Not
    // suitable / Not enough data products are covered by the minimum score instead.
    if (base.score !== null && baseGeneral !== null && (general === null || general < baseGeneral)) continue;
    better.push({ ...x, general, likeness: likeness(words, nameWords(x.product)) });
  }
  funnel.better = better.length;
  if (!better.length) return none("none_better");

  better.sort(
    (x, y) =>
      (y.assessment.score ?? 0) - (x.assessment.score ?? 0) ||
      (y.general ?? -1) - (x.general ?? -1) ||
      y.likeness - x.likeness ||
      x.product.id.localeCompare(y.product.id),
  );

  const w = weightsFor(needs, rules);
  const explain = (x: Ranked): Alternative => ({ product: x.product, assessment: x.assessment, reasons: reasonsFor(product, base, x, w, rules) });
  const verified = better.filter((x) => x.product.verified).slice(0, limit).map(explain);
  const unverified = includeUnverified
    ? better.filter((x) => !x.product.verified).slice(0, limit - verified.length).map(explain)
    : [];
  return { verified, unverified, empty: verified.length + unverified.length ? null : "unverified_only", funnel };
}

// Retest 3 S1: heart disease and gout too (Pepsi and Lucozade were offered with heart disease).
const SUGAR_CONDITIONS: readonly ConditionId[] = ["diabetes", "prediabetes", "diabetes_t1", "low_carb", "fatty_liver", "infant", "heart", "gout"];
const CARB_CONDITIONS: readonly ConditionId[] = ["diabetes", "prediabetes", "low_carb"];

/**
 * An option must itself be fine for every condition, not just better than what was scanned
 * (fix plan P0-02):
 * - every nutrient a condition weighs at 2 or more is on record and not high;
 * - with diabetes, prediabetes, low carb, fatty liver or a baby, a drink must be low in sugar
 *   (2.5 g per 100 ml or less) and a food must not be high in sugar or carbohydrate.
 * Foods eaten a little at a time are judged per portion, like their score.
 */
export function passesConditionLimits(q: Product, needs: HealthNeeds, rules: RulesConfig = DEFAULT_RULES): boolean {
  if (!needs.conditions.length) return true;
  const portion = portionFor(q);
  const view = portion ? portionView(q, rules, portion) : { product: q, rules };
  const w = weightsFor(needs, rules);
  for (const n of Object.keys(w) as NutrientKey[]) {
    if ((w[n] ?? 0) < 2) continue;
    const v = view.product.nutr[n];
    if (!hasValue(v) || band(v, q.kind, n, view.rules) === "red") return false;
  }
  if (needs.conditions.some((c) => SUGAR_CONDITIONS.includes(c))) {
    const sugar = view.product.nutr.sugars_g;
    if (!hasValue(sugar)) return false;
    const b = band(sugar, q.kind, "sugars_g", view.rules);
    if (q.kind === "drink" ? b !== "green" : b === "red") return false;
  }
  if (q.kind === "food" && needs.conditions.some((c) => CARB_CONDITIONS.includes(c)) && hasValue(q.carbs_g) && q.carbs_g > CARB_BANDS.food[1]) return false;
  return true;
}

/** Verified options only (the first tier of `recommend`). */
export function alternatives(
  product: Product,
  candidates: readonly Product[],
  needs: HealthNeeds,
  rules: RulesConfig = DEFAULT_RULES,
  limit = 3,
): Alternative[] {
  return recommend(product, candidates, needs, rules, { limit, includeUnverified: false }).verified;
}

/**
 * A second, clearly labelled tier for when there are few verified alternatives: products
 * staff haven't checked yet. The same bar otherwise (same category, ingredients on record,
 * near-complete data, passes the person's allergy checks on that data, better score, at least
 * a "Moderate match"). The caller must say they aren't verified and to check the pack.
 */
export function unverifiedOptions(
  product: Product,
  candidates: readonly Product[],
  needs: HealthNeeds,
  rules: RulesConfig = DEFAULT_RULES,
  limit = 3,
): Alternative[] {
  return recommend(
    product,
    candidates.filter((q) => !q.verified),
    needs,
    rules,
    { limit },
  ).unverified;
}

/** Words in a product's name that say what it is (flavour, type), without its brand or sizes. */
function nameWords(p: Product): Set<string> {
  const brand = new Set(normalize(p.brand).split(/[^\p{L}]+/u));
  return new Set(
    normalize(p.name)
      .split(/[^\p{L}]+/u)
      .filter((t) => t.length > 2 && !brand.has(t)),
  );
}

/** Share of name words two products have in common (0–1). Only ever breaks a tie. */
function likeness(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return shared / (a.size + b.size - shared);
}

/**
 * Up to three reasons, most important first. Comparisons with the scanned product when it has
 * the values to compare; otherwise what is good about the option itself, so an option is never
 * shown without saying why (a product with no panel on record had nothing to compare with).
 */
function reasonsFor(product: Product, base: Assessment, x: Ranked, w: Weights, rules: RulesConfig): string[] {
  const unit = unitFor(product.kind);
  const priority = (Object.keys(w) as NutrientKey[]).sort((a, b) => (w[b] ?? 0) - (w[a] ?? 0));
  // Most important nutrient first; among equal weights, the biggest improvement first.
  const cuts: { n: NutrientKey; pct: number }[] = [];
  for (const n of priority) {
    const c = product.nutr[n];
    const v = x.product.nutr[n];
    if (hasValue(c) && hasValue(v) && c > 0 && v < c) {
      const pct = Math.round(((c - v) / c) * 100);
      if (pct >= 10) cuts.push({ n, pct });
    }
  }
  cuts.sort((a, b) => (w[b.n] ?? 0) - (w[a.n] ?? 0) || b.pct - a.pct);
  const reasons = cuts.map((c) => `${c.pct}% less ${NUTRIENT_LABEL[c.n].toLowerCase()} per 100 ${unit}`);
  // Ingredient concerns the scanned product has and this one doesn't (trans fat, phosphates…).
  for (const f of base.flags ?? []) if (!(x.assessment.flags ?? []).includes(f)) reasons.push(SIGNAL_REASON[f]);
  const cf = product.fibre_g;
  const vf = x.product.fibre_g;
  if (hasValue(vf) && vf >= 3 && (!hasValue(cf) || vf >= cf * 1.5)) reasons.push(`More fibre: ${vf} g per 100 ${unit}`);

  if (!reasons.length) {
    // Nothing to compare: say what the option has going for it, the person's priorities first.
    for (const n of priority) {
      const v = x.product.nutr[n];
      if (hasValue(v) && band(v, x.product.kind, n, rules) === "green")
        reasons.push(`Low ${NUTRIENT_LABEL[n].toLowerCase()}: ${formatNutrient(n, v)} per 100 ${unit}`);
    }
    if (!reasons.length) reasons.push(`${matchLabel(x.assessment)} for ${x.assessment.personal ? "your needs" : "most people"}`);
  }
  // "Passes your allergy checks" only when an allergy check is what ruled the scanned product
  // out, not a condition signal such as potassium salt for kidney disease (audit H5).
  const failedSensitivity =
    (base.status === "not_suitable" || base.status === "caution") && base.evidence.some((e) => SENSITIVITY_CODES.has(e.code));
  if (failedSensitivity) reasons.unshift("Passes your allergy and intolerance checks");
  return reasons.slice(0, 3);
}
