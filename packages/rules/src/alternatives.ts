import { notAssessed } from "./scope";
import { assess, band, fatDominant, formatNutrient, hasValue, matchLabel, NUTRIENT_LABEL, unitFor, weightsFor } from "./assess";
import { DEFAULT_RULES } from "./config";
import { foreignIngredientLanguage } from "./language";
import { findTerms, normalize } from "./lexicon";
import { matchText } from "./ingredients";
import { SIGNAL_LEXICONS, SIGNAL_REASON } from "./signals";
import { CARB_BANDS, isSugaryDrink } from "./extended";
import { portionFor, portionView } from "./portion";
import { classifyWater, PLAIN_WATER } from "./water";
import type { Alternative, Assessment, ConditionId, EvidenceCode, HealthNeeds, NutrientKey, Product, RulesConfig, Weights } from "./types";
import { NO_NEEDS, NUTRIENTS } from "./types";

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
 *    - at least a Moderate match (MIN_ALTERNATIVE_SCORE), or a Good match (UNSCORED_MIN_SCORE)
 *      and not a sugary drink when the scanned product has no score to compare with (2026.12.1). Before, a Not suitable or Not enough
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

/**
 * The bar when the scanned product has no score to improve on: a Good match. A Moderate one is
 * only worth showing next to something it is measurably better than.
 */
export const UNSCORED_MIN_SCORE = 75;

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
  /**
   * Only when both lists are empty (fix list 2026-11-28 P0-1): up to 3 products in the category
   * that are better than the scanned one but don't pass every check. Shown as "Better, but not a
   * perfect match", each with its `shortfall`. Never one that fails an allergy, intolerance,
   * avoid-word or "may contain" check, and never one with values under review.
   */
  nearMatches: Alternative[];
  /**
   * For a sugary drink (P0-1): plain water and unsweetened drinks from any category that pass
   * every check. Empty when `swapCandidates` wasn't given or the drink isn't sugary.
   */
  swaps: Alternative[];
}

export interface RecommendOptions {
  /** Most options returned over both tiers (default 3). Verified ones come first. */
  limit?: number;
  /** Fill the places verified products leave with unverified ones (default true). */
  includeUnverified?: boolean;
  /** Drinks from other categories (water, unsweetened drinks) to offer as swaps for a sugary drink. */
  swapCandidates?: readonly Product[];
}

/**
 * "Better, but not a perfect match" when no score is clearly higher: how much lower a value the
 * scanned product is amber or red on must be (a quarter), and how far below the scanned
 * product's general score the option may sit (scores this close are the same rating).
 */
const LESS_OF_CUT = 0.25;
const LESS_OF_SLACK = 2;

/** Most swaps shown (water first). */
export const MAX_SWAPS = 2;

/** The category id for products nobody has filed yet (see label.ts completenessOf). */
const UNCATEGORISED = "uncategorised";

/** Evidence that comes from the allergy, intolerance and avoid-word checks. */
const SENSITIVITY_CODES: ReadonlySet<EvidenceCode> = new Set(["allergen", "custom_avoid", "intolerance", "trace", "possible"]);

/** A candidate that passed every stage of `eligible()`: it may be offered, in any order. */
export interface Eligible {
  product: Product;
  /** For this person. */
  assessment: Assessment;
  /** Its score for someone with no declared needs. */
  general: number | null;
  /** Share of name words it has in common with the scanned product (0–1). */
  likeness: number;
}

export interface EligibleResult {
  /** Every candidate that passed all four stages, in no particular order. */
  eligible: Eligible[];
  /** The scanned product, for this person. */
  base: Assessment;
  /** Set when `eligible` is empty: the stage that removed the last candidate. */
  empty: NoOptionsReason | null;
  funnel: RecommendationFunnel;
  /** Same-category products with usable data (stage 2), for near matches. */
  usable: readonly Product[];
}

export interface EligibleOptions {
  /**
   * "category" (default): candidates must be in the scanned product's category.
   * "wide": that one clause is dropped, so the caller may pass products from other categories
   * (learned neighbours). Same kind, not demo, sold in Nigeria and not the scanned product itself
   * always apply, and so does every later stage.
   */
  pool?: "category" | "wide";
}

/**
 * The gate: stages 1 to 4. Decides which candidates may be offered at all. Nothing downstream
 * (a sort, a learned ranking) can add to this list: `present()` drops anything that isn't in it.
 */
export function eligible(
  product: Product,
  candidates: readonly Product[],
  needs: HealthNeeds,
  rules: RulesConfig = DEFAULT_RULES,
  options: EligibleOptions = {},
): EligibleResult {
  const wide = options.pool === "wide";
  const funnel: RecommendationFunnel = { pool: 0, usable: 0, passChecks: 0, goodEnough: 0, better: 0 };
  const base = assess(product, needs, rules);
  let usableSoFar: readonly Product[] = [];
  const none = (empty: NoOptionsReason): EligibleResult => ({ eligible: [], base, empty, funnel, usable: usableSoFar });
  if (notAssessed(product)) return none("not_assessed");
  const filed = !!product.categoryId && product.categoryId !== UNCATEGORISED;
  if (!filed && !(wide && candidates.length)) return none("no_category");

  // 1. Pool. A powder (per 100 g) and a ready-to-drink product (per 100 ml) can't be compared.
  // Demo and seed records are never offered (fix plan P0-06).
  // Not sold in Nigeria: never an option, however good (Retest 1 N4).
  const pool = candidates.filter(
    (q) => (wide || q.categoryId === product.categoryId) && q.kind === product.kind && q.id !== product.id && !q.demo && q.soldInNigeria !== false,
  );
  funnel.pool = pool.length;
  if (!pool.length) return none("no_candidates");

  // 2. Usable data.
  // Rules 2026.12.5: a product with no salt or no sugar value is rated now, but a rating with a
  // gap in it is no ground for telling someone to buy it instead.
  const usable = pool.filter(
    (q) =>
      q.completeness >= rules.alternativeMinCompleteness &&
      q.ingredients.length > 0 &&
      !foreignIngredientLanguage(q.ingredients) &&
      hasValue(q.nutr.salt_g) &&
      (hasValue(q.nutr.sugars_g) || fatDominant(q)),
  );
  funnel.usable = usable.length;
  // Near matches stay in the scanned product's own category, whatever the pool.
  usableSoFar = wide ? usable.filter((q) => filed && q.categoryId === product.categoryId) : usable;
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
  // A scanned product with no score (Not suitable, Not enough data, Data under review) gives
  // nothing to be better than, so "better" can't be shown. Then only a Good match is offered, and
  // never a sugary drink (audit of 2026-12-04: Coca-Cola Zero Sugar with no panel on record was
  // offered Coca-Cola Original and Pepsi, each a 70; 75% of all options went to unscored products).
  const unscored = base.score === null;
  const minScore = unscored ? UNSCORED_MIN_SCORE : MIN_ALTERNATIVE_SCORE;
  const good = passing.filter((x) => (x.assessment.score ?? 0) >= minScore && !(unscored && isSugaryDrink(x.product)));
  funnel.goodEnough = good.length;
  if (!good.length) return none("none_good_enough");

  // A Caution product (a trace, a possible source, a potassium salt…) is improved on by anything
  // that passes the person's checks: asking for 10 more points left a Caution 94 with no options
  // at all (re-audit R11). The general-score rule below still keeps worse products out.
  const baseScore = base.status === "caution" ? 0 : (base.score ?? 0);
  const baseGeneral = assess(product, NO_NEEDS, rules).score;
  const words = nameWords(product);
  const better: Eligible[] = [];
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
  return { eligible: better, base, empty: null, funnel, usable: usableSoFar };
}

/**
 * The rule order: personal score, then general score, then how alike the names are, then id.
 * Returns a new list.
 */
export function rankByScore(items: readonly Eligible[]): Eligible[] {
  return [...items].sort(
    (x, y) =>
      (y.assessment.score ?? 0) - (x.assessment.score ?? 0) ||
      (y.general ?? -1) - (x.general ?? -1) ||
      y.likeness - x.likeness ||
      x.product.id.localeCompare(y.product.id),
  );
}

/**
 * Turns an ordered list into what the person sees: the verified tier, then the unverified one,
 * up to the limit, each option with its reasons; or the reason there are none, with near matches.
 *
 * `ordered` may come from anywhere (the rule sort, a learned ranker). It is never trusted: an
 * entry that isn't in `result.eligible`, or that appears twice, is dropped here.
 */
export function present(
  product: Product,
  result: EligibleResult,
  ordered: readonly Eligible[],
  needs: HealthNeeds,
  rules: RulesConfig = DEFAULT_RULES,
  options: RecommendOptions = {},
): Recommendation {
  const limit = Math.max(0, Math.floor(options.limit ?? 3));
  const includeUnverified = options.includeUnverified ?? true;
  const { funnel, base } = result;
  if (result.empty === "not_assessed") return { verified: [], unverified: [], empty: "not_assessed", funnel, nearMatches: [], swaps: [] };
  // Swaps for a sugary drink don't depend on its category, so they come with every answer.
  const swaps = swapsFor(product, options.swapCandidates ?? [], needs, rules);
  // Nothing passes every check: the best of the category that is still better (P0-1).
  const none = (empty: NoOptionsReason): Recommendation => ({
    verified: [],
    unverified: [],
    empty,
    funnel,
    nearMatches: includeUnverified ? nearMatchesFor(product, result.usable, needs, rules, Math.min(limit, 3)) : [],
    swaps,
  });
  if (result.empty) return none(result.empty);

  const allowed = new Map(result.eligible.map((e) => [e.product.id, e]));
  const better: Eligible[] = [];
  for (const x of ordered) {
    const e = allowed.get(x.product.id);
    if (!e) continue;
    allowed.delete(x.product.id);
    better.push(e);
  }

  const w = weightsFor(needs, rules);
  const explain = (x: Eligible): Alternative => ({ product: x.product, assessment: x.assessment, reasons: reasonsFor(product, base, x, w, rules) });
  const verified = better.filter((x) => x.product.verified).slice(0, limit).map(explain);
  const unverified = includeUnverified
    ? better.filter((x) => !x.product.verified).slice(0, limit - verified.length).map(explain)
    : [];
  if (!verified.length && !unverified.length) return none("unverified_only");
  return { verified, unverified, empty: null, funnel, nearMatches: [], swaps };
}

/** The gate, the rule order and the presentation in a row. */
export function recommend(
  product: Product,
  candidates: readonly Product[],
  needs: HealthNeeds,
  rules: RulesConfig = DEFAULT_RULES,
  options: RecommendOptions = {},
): Recommendation {
  const r = eligible(product, candidates, needs, rules);
  return present(product, r, rankByScore(r.eligible), needs, rules, options);
}

/**
 * "Better, but not a perfect match" (fix list 2026-11-28 P0-1). Every logged-in person with high
 * blood pressure, diabetes and a peanut allergy was told none of the other products in the
 * category pass every check, for Indomie, Milo, Coca-Cola, Coco Pops, Lucozade and Nutzy.
 *
 * From the usable products of the category (data and an English list on record, sold here):
 * - never one that fails an allergy, intolerance, avoid-word or "may contain" check, nor one
 *   that is Not suitable for any reason or has values under review;
 * - it must have a personal score, beat the scanned product's personal score by the margin when
 *   that has one, and never be worse for everyone (general score); with no personal score to
 *   beat (Not suitable, Not enough data), its general score must beat the scanned one's by the margin.
 * Ranked like options. Each says what it is better at and why it isn't a perfect match.
 */
function nearMatchesFor(product: Product, usable: readonly Product[], needs: HealthNeeds, rules: RulesConfig, limit: number): Alternative[] {
  if (!usable.length || limit <= 0) return [];
  const base = assess(product, needs, rules);
  const baseGeneral = assess(product, NO_NEEDS, rules).score;
  const basePersonal = base.status === "scored" ? base.score : base.status === "caution" ? 0 : null;
  if (basePersonal === null && baseGeneral === null) return [];
  const margin = rules.alternativeMargin;
  const words = nameWords(product);
  // Live check 2026-12-10 (rules 2026.12.2): Coca-Cola's only "better" option for someone with
  // type 2 diabetes was Lucozade Energy, the UK reduced-sugar recipe (sweeteners, caffeine) on a
  // record with no proof it is what Nigeria sells. Beside a sugary drink, for someone watching
  // sugar, a "better" drink has no sweetener and is known to be the Nigerian product.
  const strictDrink = product.kind === "drink" && isSugaryDrink(product) && needs.conditions.some((c) => SUGAR_CONDITIONS.includes(c));
  const sweet = (rules.signals ?? SIGNAL_LEXICONS).sweetener ?? SIGNAL_LEXICONS.sweetener;
  const found: Eligible[] = [];
  for (const q of usable) {
    if (strictDrink && (q.origin === "unconfirmed" || findTerms(matchText(q.ingredients), sweet.terms, sweet.exclusions).length)) continue;
    const a = assess(q, needs, rules);
    if (a.underReview || a.score === null || (a.status !== "scored" && a.status !== "caution")) continue;
    if (a.evidence.some((e) => SENSITIVITY_CODES.has(e.code))) continue;
    const general = assess(q, NO_NEEDS, rules).score;
    if (general === null) continue;
    // With no personal score to beat, a sugary drink is never "better" (as for options).
    if (basePersonal === null && isSugaryDrink(q)) continue;
    if (basePersonal !== null) {
      if (a.score < basePersonal + margin) continue;
      if (baseGeneral !== null && general < baseGeneral) continue;
    } else if (general < (baseGeneral ?? 0) + margin) continue;
    found.push({ product: q, assessment: a, general, likeness: likeness(words, nameWords(q)) });
  }
  // Nothing scores clearly higher: in some categories everything is alike (re-audit of
  // 2026-12-10: for high blood pressure with diabetes every instant noodle scored 30 to 38 and
  // every chocolate drink powder 33 to 38, so Indomie and Milo were left with nothing). Then the
  // one that is clearly lower in something the scanned product has too much of, and no worse in
  // anything else, is still worth showing: "45% less salt", with what is still wrong with it.
  if (!found.length && !base.underReview) {
    const baseLimits = conditionLimitFailures(product, needs, rules).length;
    const lessOfWeights = weightsFor(needs, rules);
    for (const q of usable) {
      if (isSugaryDrink(q)) continue;
      if (strictDrink && (q.origin === "unconfirmed" || findTerms(matchText(q.ingredients), sweet.terms, sweet.exclusions).length)) continue;
      const a = assess(q, needs, rules);
      if (a.underReview || a.score === null || (a.status !== "scored" && a.status !== "caution")) continue;
      if (a.evidence.some((e) => SENSITIVITY_CODES.has(e.code))) continue;
      if (basePersonal !== null && a.score < basePersonal) continue;
      const general = assess(q, NO_NEEDS, rules).score;
      if (general === null || (baseGeneral !== null && general < baseGeneral - LESS_OF_SLACK)) continue;
      if (conditionLimitFailures(q, needs, rules).length > baseLimits) continue;
      const lower: NutrientKey[] = [];
      const worse: NutrientKey[] = [];
      for (const n of NUTRIENTS) {
        const c = product.nutr[n];
        const v = q.nutr[n];
        if (!hasValue(c)) continue;
        // A value the scanned product has and this one lacks can't be called "no worse".
        if (!hasValue(v)) worse.push(n);
        else if (band(c, product.kind, n, rules) !== "green" && v <= c * (1 - LESS_OF_CUT)) lower.push(n);
        else if (v > c * 1.1 && band(v, q.kind, n, rules) !== "green") worse.push(n);
      }
      // Lower in something that matters at least as much to this person as anything it is
      // worse in: for diabetes, less salt doesn't make up for more sugar.
      const weight = (n: NutrientKey) => lessOfWeights[n] ?? 0;
      if (lower.some((l) => worse.every((m) => weight(m) < weight(l))))
        found.push({ product: q, assessment: a, general, likeness: likeness(words, nameWords(q)) });
    }
  }
  found.sort(
    (x, y) =>
      Number(y.product.verified) - Number(x.product.verified) ||
      (y.assessment.score ?? 0) - (x.assessment.score ?? 0) ||
      (y.general ?? -1) - (x.general ?? -1) ||
      y.likeness - x.likeness ||
      x.product.id.localeCompare(y.product.id),
  );
  const w = weightsFor(needs, rules);
  return found.slice(0, limit).map((x) => ({
    product: x.product,
    assessment: x.assessment,
    reasons: reasonsFor(product, base, x, w, rules),
    shortfall: shortfallFor(x.product, x.assessment, needs, rules),
  }));
}

/**
 * Categories close enough to stand in for one another when a category has nothing better to
 * offer (live check 2026-12-10: Indomie, the Indomie cup and a mayonnaise got no alternative and
 * no closest match, because instant noodles are all alike). Same kind (food or drink) always.
 */
export const RELATED_CATEGORIES: Readonly<Record<string, readonly string[]>> = {
  "instant-noodles": ["pasta", "rice"],
  pasta: ["rice", "instant-noodles"],
  rice: ["pasta"],
  biscuits: ["snacks", "nuts", "cakes-pastries"],
  snacks: ["nuts", "biscuits"],
  "cakes-pastries": ["biscuits", "bread"],
  confectionery: ["nuts", "biscuits"],
  bread: ["breakfast-cereals"],
  "breakfast-cereals": ["custard", "bread"],
  custard: ["breakfast-cereals"],
  // Not tomato paste: a tomato seasoning mix came up as the option for a mayonnaise.
  sauces: ["spreads"],
  spreads: ["sauces"],
  "soft-drinks": ["juice-drinks", "malt-drinks", "tea-coffee"],
  "juice-drinks": ["soft-drinks", "yoghurt-drinks"],
  "malt-drinks": ["soft-drinks", "chocolate-drinks"],
  "energy-drinks": ["soft-drinks", "tea-coffee"],
  "chocolate-drinks": ["malt-drinks", "milk-powder", "tea-coffee"],
  "milk-powder": ["chocolate-drinks"],
  yoghurt: ["yoghurt-drinks", "milk"],
  "yoghurt-drinks": ["yoghurt", "milk", "juice-drinks"],
  milk: ["yoghurt-drinks", "milk-powder"],
};

/**
 * The closest thing from a related category, for when the product's own category gives no
 * option, near match or swap. The bar is the full gate (`eligible` with the wide pool): same
 * kind, sold in Nigeria, usable data, every allergy and condition check passed, at least a
 * Moderate match and better than the scanned product. Each says it is a different kind of
 * product, so it is never read as a like-for-like swap.
 */
export function relatedOptions(product: Product, candidates: readonly Product[], needs: HealthNeeds, rules: RulesConfig = DEFAULT_RULES, limit = 3): Alternative[] {
  const related = RELATED_CATEGORIES[product.categoryId];
  if (!related || limit <= 0) return [];
  const r = eligible(product, candidates.filter((q) => related.includes(q.categoryId)), needs, rules, { pool: "wide" });
  if (!r.eligible.length) return [];
  const w = weightsFor(needs, rules);
  return rankByScore(r.eligible)
    .slice(0, limit)
    .map((x) => ({
      product: x.product,
      assessment: x.assessment,
      reasons: reasonsFor(product, r.base, x, w, rules),
      shortfall: [`A different kind of product (${x.product.categoryName.toLowerCase()}), not a like-for-like swap.`],
    }));
}

/** Why a near match isn't a perfect one, most important first (at most 2). */
function shortfallFor(q: Product, a: Assessment, needs: HealthNeeds, rules: RulesConfig): string[] {
  const out: string[] = [];
  if (a.status === "caution") {
    const why = a.evidence.find((e) => e.code === "ingredient" || e.code === "high");
    out.push(why ? why.text : "Has something to be careful about for your needs: open it to see what.");
  }
  out.push(...conditionLimitFailures(q, needs, rules));
  if ((a.score ?? 0) < MIN_ALTERNATIVE_SCORE) out.push(`Still only a ${matchLabel(a).toLowerCase()} for you (${a.score}%).`);
  // Said plainly: a 60 offered beside a product with no score isn't a good match.
  if (!out.length && (a.score ?? 0) < GOOD_MATCH_SCORE) out.push(`Still only a ${matchLabel(a).toLowerCase()} for you (${a.score}%).`);
  if (!out.length) out.push("Not clearly better on every check for your needs.");
  return [...new Set(out)].slice(0, 2);
}

/**
 * Swaps for a sugary drink (P0-1): "The result page already tells users plain water is the best
 * swap but never links to one." Plain water first, then drinks with no sugar and no sweetener
 * (0.5 g sugar per 100 ml or less), from any category, that pass every check.
 */
function swapsFor(product: Product, candidates: readonly Product[], needs: HealthNeeds, rules: RulesConfig): Alternative[] {
  if (!candidates.length || product.kind !== "drink" || !isSugaryDrink(product) || product.categoryId === "water") return [];
  const sugar = product.nutr.sugars_g as number;
  const found: (Eligible & { water: boolean })[] = [];
  for (const q of candidates) {
    if (q.id === product.id || q.kind !== "drink" || q.demo || q.soldInNigeria === false) continue;
    const w = classifyWater(q);
    const water = !!w && PLAIN_WATER.has(w.type);
    const a = assess(q, needs, rules);
    if (a.status !== "scored" || a.score === null || a.underReview || a.score < MIN_ALTERNATIVE_SCORE) continue;
    // Plain water has nothing to limit (an empty panel isn't a gap, as in assess()).
    if (!water) {
      if (!passesConditionLimits(q, needs, rules)) continue;
      const qs = q.nutr.sugars_g;
      if (!hasValue(qs) || qs > 0.5) continue;
      if (!q.ingredients.length || foreignIngredientLanguage(q.ingredients)) continue;
      // "Unsweetened" means no sweetener either, whatever the person's profile flags.
      const sweet = (rules.signals ?? SIGNAL_LEXICONS).sweetener ?? SIGNAL_LEXICONS.sweetener;
      if (findTerms(matchText(q.ingredients), sweet.terms, sweet.exclusions).length) continue;
    }
    found.push({ product: q, assessment: a, general: a.score, likeness: 0, water });
  }
  found.sort(
    (x, y) =>
      Number(y.water) - Number(x.water) ||
      Number(y.product.verified) - Number(x.product.verified) ||
      (y.assessment.score ?? 0) - (x.assessment.score ?? 0) ||
      x.product.id.localeCompare(y.product.id),
  );
  return found.slice(0, MAX_SWAPS).map((x) => ({
    product: x.product,
    assessment: x.assessment,
    reasons: [x.water ? `Plain water: no sugar and no calories (this drink has ${sugar} g of sugar per 100 ml)` : `No sugar and no sweetener (this drink has ${sugar} g of sugar per 100 ml)`],
  }));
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
  return conditionLimitFailures(q, needs, rules).length === 0;
}

/** The limits of passesConditionLimits that a product fails, as sentences (empty: it passes). */
export function conditionLimitFailures(q: Product, needs: HealthNeeds, rules: RulesConfig = DEFAULT_RULES): string[] {
  if (!needs.conditions.length) return [];
  const out: string[] = [];
  const portion = portionFor(q);
  const view = portion ? portionView(q, rules, portion) : { product: q, rules };
  const unit = unitFor(q.kind);
  const per100 = (n: NutrientKey) => `${formatNutrient(n, q.nutr[n] as number)} per 100 ${unit}`;
  const w = weightsFor(needs, rules);
  for (const n of Object.keys(w) as NutrientKey[]) {
    if ((w[n] ?? 0) < 2) continue;
    const v = view.product.nutr[n];
    if (!hasValue(v)) out.push(`No ${NUTRIENT_LABEL[n].toLowerCase()} value on record, and it matters for your needs.`);
    else if (band(v, q.kind, n, view.rules) === "red") out.push(`High ${NUTRIENT_LABEL[n].toLowerCase()} for your needs: ${per100(n)}.`);
  }
  if (needs.conditions.some((c) => SUGAR_CONDITIONS.includes(c))) {
    const sugar = view.product.nutr.sugars_g;
    if (!hasValue(sugar)) out.push("No sugar value on record, and it matters for your needs.");
    else {
      const b = band(sugar, q.kind, "sugars_g", view.rules);
      if (q.kind === "drink" && b !== "green")
        out.push(`Still has sugar: ${per100("sugars_g")}. For your needs a drink should have ${view.rules.thresholds.drink.sugars_g[0]} g or less.`);
      else if (q.kind === "food" && b === "red") out.push(`High sugar for your needs: ${per100("sugars_g")}.`);
    }
  }
  if (q.kind === "food" && needs.conditions.some((c) => CARB_CONDITIONS.includes(c)) && hasValue(q.carbs_g) && q.carbs_g > CARB_BANDS.food[1])
    out.push(`High carbohydrate for your needs: ${q.carbs_g} g per 100 g.`);
  return [...new Set(out)];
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
function reasonsFor(product: Product, base: Assessment, x: Eligible, w: Weights, rules: RulesConfig): string[] {
  const unit = unitFor(product.kind);
  const priority = (Object.keys(w) as NutrientKey[]).sort((a, b) => (w[b] ?? 0) - (w[a] ?? 0));
  // Most important nutrient first; among equal weights, the biggest improvement first.
  // Values the engine itself marked "Data under review" aren't compared with: "95% less sugar"
  // than a number that can't be right says nothing (audit of 2026-12-04).
  const compare = !base.underReview;
  const cuts: { n: NutrientKey; pct: number }[] = [];
  for (const n of compare ? priority : []) {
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
  if (compare && hasValue(vf) && vf >= 3 && (!hasValue(cf) || vf >= cf * 1.5)) reasons.push(`More fibre: ${vf} g per 100 ${unit}`);

  if (!reasons.length) {
    // Nothing to compare: say what the option has going for it, the person's priorities first.
    // A drink with no fat in it isn't recommended for being low in fat ("Low fat: 0 g per 100 ml"
    // was the reason given for Coca-Cola and Pepsi).
    const fat = x.product.nutr.fat_g;
    const fatFree = x.product.kind === "drink" && (!hasValue(fat) || fat < 0.5);
    for (const n of priority) {
      if (fatFree && (n === "fat_g" || n === "saturates_g")) continue;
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

// ---------------------------------------------------------------- lower in one nutrient

/** A same-category product clearly lower in one nutrient, for the food log's suggestions. */
export interface LowerOption {
  product: Product;
  assessment: Assessment;
  /** Its value per 100 g or ml, and the logged product's. */
  value: number;
  from: number;
}

/** "Clearly lower": at most this share of the logged product's value per 100. */
export const LOWER_SHARE = 0.75;

/**
 * Products to choose instead of one that adds a lot of `nutrient` to someone's log (owner
 * feedback 2026-12-05: "recommend healthier choices"). Same safety as better options: the
 * same pool (category, kind, sold in Nigeria, not demo), usable data, and the person's own
 * checks (status Scored, not under review, every condition limit). Then it must be clearly
 * lower in the nutrient per 100 and at least a Moderate match. Lowest first, then best match.
 */
export function lowerIn(
  product: Product,
  candidates: readonly Product[],
  needs: HealthNeeds,
  nutrient: "energy_kcal" | "fat_g" | "saturates_g" | "sugars_g" | "salt_g",
  rules: RulesConfig = DEFAULT_RULES,
  max = 2,
): LowerOption[] {
  const from = product.nutr[nutrient];
  if (!hasValue(from) || from <= 0 || !product.categoryId || product.categoryId === UNCATEGORISED) return [];
  return candidates
    .filter((q) => q.categoryId === product.categoryId && q.kind === product.kind && q.id !== product.id && !q.demo && q.soldInNigeria !== false)
    .filter((q) => q.completeness >= rules.alternativeMinCompleteness && q.ingredients.length > 0 && !foreignIngredientLanguage(q.ingredients))
    .filter((q) => hasValue(q.nutr[nutrient]) && (q.nutr[nutrient] as number) <= from * LOWER_SHARE)
    .map((q) => ({ product: q, assessment: assess(q, needs, rules), value: q.nutr[nutrient] as number, from }))
    .filter(
      (x) =>
        x.assessment.status === "scored" &&
        x.assessment.score !== null &&
        x.assessment.score >= MIN_ALTERNATIVE_SCORE &&
        !x.assessment.underReview &&
        passesConditionLimits(x.product, needs, rules),
    )
    .sort((a, b) => a.value - b.value || (b.assessment.score ?? 0) - (a.assessment.score ?? 0) || a.product.id.localeCompare(b.product.id))
    .slice(0, max);
}
