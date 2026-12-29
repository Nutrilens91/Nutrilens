import { BABY_FOOD, isFormula, NOT_ASSESSED, NOT_ASSESSED_UNCHECKED, notAssessed, notAssessedText } from "./scope";
import { DEFAULT_RULES } from "./config";
import { joinPrecautions, matchNodes, matchText, precautionsIn } from "./ingredients";
import { foreignIngredientLanguage } from "./language";
import { findTerms } from "./lexicon";
import { evaluateSignals, POSITIVE_RULES, SIGNAL_LEXICONS } from "./signals";
import { evaluateExtended, SUGARY_DRINK_SUGAR } from "./extended";
import { portionFor, portionView } from "./portion";
import { clearImplausibleZeros, leadingSalt, leadingSugar, ORIGIN_WARNING, plausibilityIssues, UNDER_REVIEW_TEXT } from "./quality";
import { abvFromName, ALCOHOL_NOT_SUITABLE, inferFromName } from "./infer";
import { CONDITION_TITLES } from "./names";
import { avoidConcepts, checkConcept, coveredBy, sameWord, type Concept, type WordLists } from "./vocabulary";
import { classifyWater, drinkEvidence, PLAIN_WATER, waterEvidence, waterSodiumConcern } from "./water";
import type {
  Assessment,
  AssessmentStatus,
  Band,
  Evidence,
  HealthNeeds,
  NutrientKey,
  Product,
  ProductKind,
  RulesConfig,
  Weights,
} from "./types";
import { ANY_RED_CAP, NUTRIENTS } from "./types";

/** Diets checked against the ingredient list (low carb is a nutrition check). */
const LIST_DIETS = ["halal", "vegetarian", "vegan"] as const;
/** The most a record with two or more values High per 100 g can score: below Fair (50). */
const HIGH_PER_100_CAP = 45;
type DietId = (typeof LIST_DIETS)[number];

export const NUTRIENT_LABEL: Record<NutrientKey, string> = {
  energy_kcal: "Calories",
  fat_g: "Fat",
  saturates_g: "Saturated fat",
  sugars_g: "Sugar",
  salt_g: "Salt",
};

/** A usable value. A negative amount is a data error, so it counts as missing (re-audit R5: it scored 100). */
export function hasValue(v: number | null | undefined): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

export function unitFor(kind: ProductKind): "g" | "ml" {
  return kind === "drink" ? "ml" : "g";
}

export function formatNutrient(n: NutrientKey, v: number): string {
  return `${v} ${n === "energy_kcal" ? "kcal" : "g"}`;
}

export function band(v: number | null, kind: ProductKind, n: NutrientKey, rules: RulesConfig = DEFAULT_RULES): Band {
  if (!hasValue(v)) return "none";
  const [lo, hi] = rules.thresholds[kind][n];
  if (v <= lo) return "green";
  return v > hi ? "red" : "amber";
}

/** Continuous points: green 100→80, amber 80→40, red 40→0 (0 at twice the high threshold). */
export function points(v: number, kind: ProductKind, n: NutrientKey, rules: RulesConfig = DEFAULT_RULES): number {
  const [lo, hi] = rules.thresholds[kind][n];
  const x = Math.max(0, v);
  if (x <= lo) return 100 - 20 * (x / lo);
  if (x <= hi) return 80 - (40 * (x - lo)) / (hi - lo);
  return Math.max(0, 40 - (40 * (x - hi)) / hi);
}

export function isPersonal(needs: HealthNeeds): boolean {
  return needs.conditions.length > 0 || needs.sensitivities.length > 0 || (needs.customAvoid?.length ?? 0) > 0;
}

/**
 * The general weights, raised by each condition; each nutrient keeps its highest weight.
 *
 * Conditions add emphasis, they never hide a nutrient (audit H1, rules 2026.11.6). Before,
 * condition weights replaced the general ones, so for diabetes a stock cube's 55 g of salt was
 * never looked at (Good match 80, general score 42), and for high blood pressure 40 g of sugar
 * wasn't either. Now everything the general score checks is always checked, and the "extreme"
 * cap sees it too.
 */
export function weightsFor(needs: HealthNeeds, rules: RulesConfig = DEFAULT_RULES): Weights {
  const w: Weights = { ...rules.generalWeights };
  for (const c of needs.conditions) {
    const cw = rules.conditionWeights[c] ?? {};
    for (const n of NUTRIENTS) {
      const x = cw[n];
      if (x !== undefined) w[n] = Math.max(w[n] ?? 0, x);
    }
  }
  return w;
}

/**
 * The person's conditions that give any of these nutrients more weight than it has for
 * everyone, by name ("diabetes and high blood pressure"); "" when none does.
 */
function conditionsWeighing(nutrients: readonly NutrientKey[], needs: HealthNeeds, rules: RulesConfig): string {
  const names = needs.conditions
    .filter((c) => nutrients.some((n) => (rules.conditionWeights[c]?.[n] ?? 0) > (rules.generalWeights[n] ?? 0)))
    .map((c) => (CONDITION_TITLES[c] ?? c).toLowerCase());
  const unique = [...new Set(names)];
  return unique.length <= 1 ? (unique[0] ?? "") : `${unique.slice(0, -1).join(", ")} and ${unique[unique.length - 1]}`;
}

/** A Good match needs at least this many nutrients on record (audit M6). */
export const MIN_SCORED_NUTRIENTS = 3;

/** Sugar per 100 ml above which a drink is at most Fair for everyone (Retest 3 S3). */
export const SUGARY_DRINK_GENERAL = SUGARY_DRINK_SUGAR;

export interface ScoreDetail {
  score: number | null;
  capped: boolean;
  /**
   * "priority": a nutrient weighted 2+ is red. "extreme": a nutrient is over twice the high
   * threshold. "red": any other scored nutrient is red (anyRedCap). "coverage": fewer than
   * MIN_SCORED_NUTRIENTS nutrients are on record (anyRedCap).
   */
  capReason: "priority" | "extreme" | "red" | "coverage" | null;
  /** The cap that applied (redCap or anyRedCap), or null. */
  cap: number | null;
  /** Red nutrients in the score. */
  red: NutrientKey[];
  /** Nutrients over twice their high threshold. */
  extreme: NutrientKey[];
  rows: { n: NutrientKey; band: Band; weight: number }[];
  missing: { n: NutrientKey; weight: number }[];
  missingWeight: number;
}

/** Fat gives 80% or more of the energy (margarine, butter, oils). Same per 100 g or per portion. */
export function fatDominant(p: Pick<Product, "nutr">): boolean {
  const { fat_g: fat, energy_kcal: kcal, saturates_g: sat, salt_g: salt } = p.nutr;
  // The rest of the panel must be on record, so a score still rests on at least 3 nutrients
  // (audit M6). Ratios only: spreads are scored per portion, so absolute amounts are scaled.
  return hasValue(fat) && hasValue(kcal) && kcal > 0 && (fat * 9) / kcal >= 0.8 && hasValue(sat) && hasValue(salt);
}

export function scoreWith(p: Product, w: Weights, rules: RulesConfig = DEFAULT_RULES): ScoreDetail {
  let tw = 0;
  let tp = 0;
  const rows: ScoreDetail["rows"] = [];
  const missing: ScoreDetail["missing"] = [];
  let skippedSugar = 0;
  for (const n of NUTRIENTS) {
    const weight = w[n];
    if (!weight) continue;
    const v = p.nutr[n];
    if (!hasValue(v)) {
      // Retest 3 S2: a margarine (80 g fat, 720 kcal per 100 g) was "Not enough data" for high
      // cholesterol only because sugar wasn't on its label. When fat gives 80% or more of the
      // energy there is almost no room for sugar, so a missing sugar value doesn't block.
      if (n === "sugars_g" && fatDominant(p)) {
        skippedSugar = weight;
        continue;
      }
      // Sugar is the value a drink's score turns on (audit of 2026-12-04: a juice drink with no
      // sugar value, sugar as its second ingredient and 12.6 g of carbohydrate scored 100 on
      // fat, saturates and salt, and was the top option of its category). Without it a drink
      // has no score, whatever the weights. Plain water is handled by assess().
      // Salt is that value for a seasoning cube, which is about half salt (re-audit of
      // 2026-12-10: "Stock Cubes" with no salt value on record was rated Fair).
      // Priority fix list of 2026-12-10, item 4 (rules 2026.12.4): for any product, a rating
      // that leaves out salt or sugar says more than the record knows. No salt or sugar value
      // meant "Not enough data" (the fat-dominant case above aside).
      // Rules 2026.12.5 (the product owner's decision of 2026-12-24): none of that blocks any
      // more. A missing salt or sugar value counts like any other missing value: the score is
      // lost only when what is missing weighs as much as the limit (both values for everyone,
      // or the one value a person's condition turns on). What is left is never Good (the gap
      // cap in assess()), and the ingredient list stands in for the number (leadingSugar,
      // leadingSalt there): the drink with sugar as its second ingredient is rated as high in
      // sugar, the seasoning cube as high in salt.
      missing.push({ n, weight });
      continue;
    }
    tw += weight;
    tp += weight * points(v, p.kind, n, rules);
    rows.push({ n, band: band(v, p.kind, n, rules), weight });
  }
  // Sugar is only left out when the rest of the panel is there: a score still rests on 3 nutrients (audit M6).
  if (skippedSugar && rows.length < MIN_SCORED_NUTRIENTS) missing.push({ n: "sugars_g", weight: skippedSugar });
  let score = tw ? Math.round(tp / tw) : null;
  let capped = false;
  let capReason: ScoreDetail["capReason"] = null;
  // Averaging can hide one extreme value (a stock cube at 55 g salt would still rate "Fair"),
  // so a nutrient at twice its high threshold caps the score whatever its weight.
  const extreme = rows.filter((r) => (p.nutr[r.n] as number) >= 2 * rules.thresholds[p.kind][r.n][1]).map((r) => r.n);
  const red = rows.filter((r) => r.band === "red").map((r) => r.n);
  let cap: number | null = null;
  // Not enough data means no score, so no cap either (a cap would leak into water's default 100).
  const missingWeight = missing.reduce((t, m) => t + m.weight, 0);
  if (missingWeight >= rules.missingWeightLimit) score = null;
  if (score !== null) {
    if (rows.some((r) => r.band === "red" && r.weight >= 2)) [capReason, cap] = ["priority", rules.redCap];
    else if (extreme.length) [capReason, cap] = ["extreme", rules.redCap];
    // Averaging can also lift a product with one red value to "Good" (a juice with 12 g sugar
    // per 100 ml and no fat or salt scored 84). Any red value keeps it below Good (audit H4).
    else if (red.length) [capReason, cap] = ["red", rules.anyRedCap ?? ANY_RED_CAP];
    // One or two nutrients can't show a product is good (audit M6). With the built-in weights a
    // second missing nutrient already means Not enough data; this holds whatever the weights.
    else if (rows.length < MIN_SCORED_NUTRIENTS) [capReason, cap] = ["coverage", rules.anyRedCap ?? ANY_RED_CAP];
    if (cap !== null && score > cap) {
      score = cap;
      capped = true;
    } else {
      capReason = null;
      cap = null;
    }
  }
  return { score, capped, capReason, cap, red, extreme, rows, missing, missingWeight };
}

/**
 * General (non-personal) score: equal weights over sugar, fat, saturates and salt, plus the
 * ingredient signals and positive nutrients that apply to everyone. Same as assess() with no
 * needs, so a public page and a needs-free result never disagree.
 */
export function generalScore(p: Product, rules: RulesConfig = DEFAULT_RULES): number | null {
  return assess(p, { conditions: [], sensitivities: [], customAvoid: [] }, rules).score;
}

function joinNames(ns: NutrientKey[]): string {
  return ns.map((n) => NUTRIENT_LABEL[n].toLowerCase()).join(" and ");
}

/**
 * In an allergy statement, a bare "nuts" means tree nuts (EU/UK FIC Annex II), and Open Food
 * Facts' allergen tag en:nuts is the tree-nut tag. Named nuts are left alone (audit C2).
 */
const BARE_NUTS = /(?<![\p{L}])(?<!(?:tree|pea|ground|kola|cola|tiger|shea|pine|brazil|monkey|cashew|coco|dough|butter) )nuts?(?![\p{L}])/giu;
export function allergyAdviceText(advice: string): string {
  return advice.replace(BARE_NUTS, "tree nuts");
}

/** Everything matched as "contains": the ingredients at every depth plus the allergy advice. */
function containsText(p: Product): string {
  return matchText(p.allergyAdvice ? [...p.ingredients, allergyAdviceText(p.allergyAdvice)] : p.ingredients);
}

/** The active rules' word lists, for the vocabulary's concepts that point to one. */
const listsByRules = new WeakMap<RulesConfig, WordLists>();
function wordLists(rules: RulesConfig): WordLists {
  let lists = listsByRules.get(rules);
  // One function per rules version, so the vocabulary prepares each concept once for it.
  if (!lists) {
    lists = (l) => (l.kind === "sensitivity" ? (rules.lexicons[l.id] ?? DEFAULT_RULES.lexicons[l.id]) : (rules.signals?.[l.id] ?? SIGNAL_LEXICONS[l.id]));
    listsByRules.set(rules, lists);
  }
  return lists;
}

/**
 * The concepts a person's own avoid words name (vocabulary.ts): "groundnut" is peanut, "pork"
 * is pork. One the person already ticked (or that sits under a ticked one) isn't checked twice.
 */
function avoidedConcepts(custom: readonly string[], needs: HealthNeeds): { word: string; concept: Concept }[] {
  const out: { word: string; concept: Concept }[] = [];
  for (const word of custom)
    for (const concept of avoidConcepts(word)) {
      if (coveredBy(concept, needs.sensitivities) || out.some((x) => x.concept === concept)) continue;
      out.push({ word: word.trim(), concept });
    }
  return out;
}

export function assess(input: Product, needs: HealthNeeds, rules: RulesConfig = DEFAULT_RULES): Assessment {
  if (isFormula(input)) return assessFormula(input, needs, rules);
  return input.categoryId === BABY_FOOD ? assessBabyFood(input, needs, rules) : assessProduct(input, needs, rules);
}

/**
 * Baby food (rules 2026.12.6, the product owner's decision of 2026-12-27): rated for the baby who
 * eats it, so the baby and toddler rules apply whoever is looking, on top of the person's own needs.
 */
function assessBabyFood(p: Product, needs: HealthNeeds, rules: RulesConfig): Assessment {
  const own = needs.conditions.includes("infant");
  const a = assessProduct(p, own ? needs : { ...needs, conditions: [...needs.conditions, "infant"] }, rules);
  const said = a.evidence.map((e) => e.text).join(" ");
  const notes = babyFoodNotes(p).filter((e) => !(/honey/.test(e.text) && e.code === "ingredient" && /botulism/.test(said)));
  return {
    ...a,
    personal: isPersonal(needs),
    evidence: [
      // Nobody is told their profile includes a baby when it doesn't.
      ...a.evidence.map((e) => (own ? e : { ...e, text: aboutTheBaby(e.text) })),
      { code: "note", text: "Rated by the rules for babies and toddlers, which are stricter on sugar and salt." },
      ...notes,
    ],
  };
}

function aboutTheBaby(text: string): string {
  const baby = CONDITION_TITLES.infant.toLowerCase();
  return text
    .replace(`Your health profile includes ${baby}, which is why this counts more for you.`, "This is food for a baby or toddler, which is why this counts more.")
    .replace(`your health profile (${baby}) makes`, "being food for a baby or toddler makes")
    // Beside the person's own conditions: theirs are named, the baby is the product's.
    .replace(` and ${baby}, which is why this counts more for you.`, ", and this is food for a baby or toddler, which is why this counts more.")
    .replace(` and ${baby}) makes`, ") and being food for a baby or toddler make");
}

/** Formula: the allergy, avoid-word and diet checks run; there is never a score (scope.ts says why). */
function assessFormula(p: Product, needs: HealthNeeds, rules: RulesConfig): Assessment {
  const a = assessProduct(p, { ...needs, conditions: needs.conditions.filter((c) => (LIST_DIETS as readonly string[]).includes(c)) }, rules);
  const found = a.evidence.filter((e) => FORMULA_EVIDENCE.has(e.code) || (e.code === "missing_blocking" && /checked against/.test(e.text)));
  const verdict = a.status === "not_suitable" || (a.status === "caution" && found.some((e) => e.code !== "missing_blocking"));
  return {
    ...a,
    personal: isPersonal(needs),
    status: verdict ? a.status : "not_assessed",
    score: null,
    capped: false,
    evidence: [...found, { code: "note", text: notAssessedText(notAssessed(p) ?? "") }, ...babyFoodNotes(p)],
    bonus: 0,
    penalty: 0,
    underReview: undefined,
  };
}
const FORMULA_EVIDENCE: ReadonlySet<Evidence["code"]> = new Set(["allergen", "intolerance", "custom_avoid", "trace", "possible", "ingredient"]);

function assessProduct(input: Product, needs: HealthNeeds, rules: RulesConfig): Assessment {
  let product = input;
  // Alcohol, supplements: no rating of any kind (scope.ts says why).
  const outside = NOT_ASSESSED[product.categoryId];
  if (outside) {
    const own = needs.sensitivities.length > 0 || (needs.customAvoid ?? []).length > 0;
    const evidence: Evidence[] = [{ code: "note", text: notAssessedText(outside) }];
    if (own) evidence.push({ code: "note", text: NOT_ASSESSED_UNCHECKED });
    // Alcoholic drinks (Retest 1 N1): unrated for everyone, with a visible warning, and Not
    // suitable for the conditions where no alcohol is the advice, naming each.
    let status: AssessmentStatus = "not_assessed";
    if (product.categoryId === "alcohol" && needs.conditions.some((c) => ALCOHOL_NOT_SUITABLE[c])) {
      // The verdict is about the person's conditions; the "not rated" line mustn't read as a
      // contradiction of it (Retest 2 R6).
      evidence[0] = { code: "note", text: "There's no score: NutriLens doesn't rate alcoholic drinks for anyone. The verdict above is about your conditions." };
    }
    if (product.categoryId === "alcohol") {
      const abv = product.extra?.alcohol_abv ?? abvFromName(product.name);
      evidence.unshift({
        code: "ingredient",
        text: `Alcoholic drink${typeof abv === "number" ? ` (${abv}% alcohol by volume)` : ""}. Alcohol harms health at any level of drinking (WHO); never drink and drive.`,
      });
      for (const c of needs.conditions) {
        const why = ALCOHOL_NOT_SUITABLE[c];
        if (!why) continue;
        status = "not_suitable";
        evidence.unshift({ code: "ingredient", text: `Your health profile includes ${CONDITION_TITLES[c].toLowerCase()}, so this isn't suitable for you: ${why}` });
      }
    }
    return {
      rulesVersion: rules.version,
      engineVersion: DEFAULT_RULES.version,
      personal: isPersonal(needs),
      status,
      score: null,
      capped: false,
      evidence,
      hits: [],
      unchecked: own,
      bonus: 0,
      penalty: 0,
      flags: [],
    };
  }
  // Data quality first (rules 2026.11.25, fix plan P0-04/P0-05): an implausible 0 is "not on
  // the label", and values that can't be right make the record "Data under review".
  const zeros = clearImplausibleZeros(product);
  product = zeros.product;
  // The caller's checks (with the rest of the category) come first; the engine's own "less
  // sugar" check only when the caller had nothing to compare with.
  const given = product.dataIssues ?? [];
  const lessSugarGiven = given.some((t) => t.startsWith('It is sold as "less sugar"'));
  const issues = [...new Set([...given, ...plausibilityIssues(product).filter((t) => !(lessSugarGiven && t.startsWith('It is sold as "less sugar"')))])];
  const water = classifyWater(product);
  const plainWater = !!water && PLAIN_WATER.has(water.type);
  // A list we can't read, with a machine reading of it on record: the checks run on the reading.
  // What they find counts; finding nothing is still "couldn't be fully checked" (below).
  const unreadable = foreignIngredientLanguage(product.ingredients);
  const read = unreadable && product.reading?.ingredients.length ? product.reading : null;
  const source: Product = read
    ? {
        ...product,
        ingredients: read.ingredients,
        allergyAdvice: [product.allergyAdvice, read.allergyAdvice].filter(Boolean).join(". "),
        mayContain: joinPrecautions(product.mayContain, read.mayContain),
      }
    : product;
  // Plain water with no list on record: its one ingredient is water (so a water allergy or an
  // avoid word still matches, and nobody is told it "couldn't be checked").
  const withList = plainWater && source.ingredients.length === 0 ? { ...source, ingredients: ["Water"] } : source;
  // "May contain…" still inside the stored ingredient strings or the allergy statement is a
  // trace warning, not an ingredient (re-audit R6). The catalogue separates them on the way in;
  // this covers records that weren't.
  const p: Product = { ...withList, mayContain: joinPrecautions(withList.mayContain, precautionsIn([...withList.ingredients, withList.allergyAdvice])) };
  const ingredientsText = containsText(p);
  let status: AssessmentStatus = "scored";
  const evidence: Evidence[] = [];
  const hits: string[] = [];

  // A need this version has no word list for (a profile saved by newer code) can't be checked:
  // say so rather than crash or pass it (re-audit R3).
  let unknownNeed = false;
  for (const id of needs.sensitivities) {
    if (id === "water" && !plainWater) continue;
    const lex = rules.lexicons[id] ?? DEFAULT_RULES.lexicons[id];
    if (!lex) {
      unknownNeed = true;
      continue;
    }
    const found = findTerms(ingredientsText, lex.terms, lex.exclusions);
    if (found.length) {
      if (lex.kind === "allergy") status = "not_suitable";
      else if (status === "scored") status = "caution";
      evidence.push({
        code: lex.kind === "allergy" ? "allergen" : "intolerance",
        // Starts from the person's own profile, then the product, then what it means for them
        // (owner feedback 2026-12-05: "you have a peanut allergy; this contains peanuts, so…").
        text:
          lex.kind === "allergy"
            ? `Your health profile says you have ${lex.label}. This product contains ${found[0]}, so it isn't suitable for you.`
            : `Your health profile says you have ${lex.label}. This product contains ${found[0]}, so it may not agree with you.`,
      });
      hits.push(...found);
    } else if (p.mayContain && findTerms(p.mayContain, [...lex.terms, ...lex.possible], lex.exclusions).length) {
      // "May contain nuts" is a trace warning for both peanut and tree nut allergies.
      if (status === "scored") status = "caution";
      evidence.push({
        code: "trace",
        text: `Your health profile says you have ${lex.label}. The label says "${p.mayContain}", so traces are possible.`,
      });
    } else {
      const maybe = findTerms(ingredientsText, lex.possible, [...lex.exclusions, ...lex.terms]);
      if (maybe.length) {
        if (status === "scored") status = "caution";
        evidence.push({
          code: "possible",
          text: `Your health profile says you have ${lex.label}. This product contains ${maybe[0]}, which is sometimes made from ${lex.noun}: check the pack or ask the maker.`,
        });
        hits.push(...maybe);
      }
    }
  }

  // Wildcards are for the reviewed lexicons only; a person's own words match as whole words.
  const custom = (needs.customAvoid ?? []).map((w) => w.replace(/\*/g, "")).filter((w) => w.trim());
  if (custom.length) {
    // A word that names a concept (vocabulary.ts) is checked as that concept, with its other
    // names and its exclusions: "groundnut" finds "peanuts", "dairy" finds "whey", "pork" finds
    // "lard", and "meat" doesn't find "coconut meat" (rules 2026.11.9/10). Any other word is
    // matched as written.
    const written = custom.filter((w) => !avoidConcepts(w).length);
    const found = findTerms(ingredientsText, written);
    let traceSaid = false;
    if (found.length) {
      status = "not_suitable";
      evidence.push({ code: "custom_avoid", text: `Your health profile says you avoid ${found[0]}. This product contains it, so it isn't suitable for you.` });
      hits.push(...found);
    } else if (p.mayContain && findTerms(p.mayContain, written).length) {
      if (status === "scored") status = "caution";
      evidence.push({ code: "trace", text: `The label says "${p.mayContain}", which may include something your health profile says you avoid.` });
      traceSaid = true;
    }
    const lists = wordLists(rules);
    for (const { word, concept } of avoidedConcepts(custom, needs)) {
      const r = checkConcept(concept, ingredientsText, p.mayContain, lists, matchNodes(p.ingredients));
      if (r.contains.length) {
        const fresh = r.contains.filter((t) => !hits.includes(t));
        status = "not_suitable";
        const first = fresh[0];
        if (first !== undefined)
          evidence.push({
            code: "custom_avoid",
            text: sameWord(first, word)
              ? `Your health profile says you avoid ${first}. This product contains it, so it isn't suitable for you.`
              : `Your health profile says you avoid "${word}" (checked as ${concept.label}). This product contains ${first}, so it isn't suitable for you.`,
          });
        hits.push(...fresh);
      } else if (r.trace) {
        if (status === "scored") status = "caution";
        if (!traceSaid) evidence.push({ code: "trace", text: `Your health profile says you avoid "${word}". The label says "${p.mayContain}", so traces are possible.` });
        traceSaid = true;
      } else if (r.possible.length) {
        if (status === "scored") status = "caution";
        evidence.push({ code: "possible", text: `Your health profile says you avoid "${word}". This product contains ${r.possible[0]}, which is sometimes ${concept.label}: check the pack or ask the maker.` });
        hits.push(...r.possible.filter((t) => !hits.includes(t)));
      }
    }
  }

  // No ingredient list means nothing was checked: never report "no conflicts" to someone with
  // an allergy, intolerance or avoid word. (Allergy advice alone isn't a full list.)
  const checksSomething = needs.sensitivities.length > 0 || custom.length > 0;
  // A diet (halal, vegetarian, vegan) is checked against the list too: with none on record it
  // is "Not enough data", not a pass (Retest 4 A3). The name check below still applies.
  const diets = needs.conditions.filter((c): c is DietId => (LIST_DIETS as readonly string[]).includes(c));
  if ((checksSomething || diets.length > 0) && p.ingredients.length === 0) {
    if (status === "scored") status = "insufficient";
    evidence.push({
      code: "missing_blocking",
      text: checksSomething
        ? `No ingredient list on record, so it couldn't be checked against your allergies${diets.length ? ", your diet" : ""} and things you avoid. Check the pack.`
        : "No ingredient list on record, so it couldn't be checked against your diet. Check the pack.",
    });
  }
  // The usual recipe for this kind of product, not this pack's list (Product.ingredientsTypical):
  // anything found above stands, but nothing found isn't a pass.
  const typicalList = !!p.ingredientsTypical && p.ingredients.length > 0;
  if (typicalList && (checksSomething || diets.length > 0)) {
    if (status === "scored") status = "insufficient";
    evidence.push({
      code: "missing_blocking",
      text: checksSomething
        ? `The ingredients on record are the usual recipe for this product, not read from its pack, so it couldn't be fully checked against your allergies${diets.length ? ", your diet" : ""} and things you avoid. Check the pack.`
        : "The ingredients on record are the usual recipe for this product, not read from its pack, so it couldn't be fully checked against your diet. Check the pack.",
    });
  }
  if (unknownNeed) {
    if (status === "scored") status = "insufficient";
    evidence.push({
      code: "missing_blocking",
      text: "Part of your health profile can't be read by this version of NutriLens, so this product couldn't be checked against your allergies and things you avoid. Open your profile and save it again, and check the pack.",
    });
  }
  // A list in another language matches none of our (English) words, so it is as unchecked as
  // no list at all (audit C1). Anything it did match above still counts.
  const foreign = read ? unreadable : foreignIngredientLanguage(p.ingredients);
  if (foreign && checksSomething) {
    // With a machine reading, anything found above stands; nothing found isn't a pass.
    const found = status !== "scored";
    if (status === "scored") status = "insufficient";
    evidence.push({
      code: "missing_blocking",
      text: read
        ? `The ingredient list on record is in ${foreign}. It was checked against your allergies and things you avoid in a machine translation that NutriLens staff haven't confirmed yet${found ? "" : ", which found none of them"}. Check the pack.`
        : `The ingredient list on record is in ${foreign}, so it couldn't be fully checked against your allergies and things you avoid. Check the pack.`,
    });
  }

  // Foods eaten a little at a time are scored per portion (fix plan P0-09, portion.ts).
  const portion = plainWater ? null : portionFor(p);
  const view = portion ? portionView(p, rules, portion) : { product: p, rules };
  const s = scoreWith(view.product, weightsFor(needs, rules), view.rules);
  const unit = unitFor(p.kind);
  if (portion && s.rows.length)
    evidence.push({
      code: "note",
      text: `Rated per portion: ${portion.what.toLowerCase()} are used a little at a time, so NutriLens rates ${portion.label}${portion.fromLabel ? "" : ", a typical portion"}, not 100 g.`,
    });

  if (s.missing.length && !plainWater) {
    const names = joinNames(s.missing.map((m) => m.n));
    if (s.missingWeight >= rules.missingWeightLimit) {
      if (status === "scored") status = "insufficient";
      evidence.push({ code: "missing_blocking", text: `No ${names} value on record, and this score depends on it.` });
    } else {
      evidence.push({ code: "missing", text: `No ${names} value on record, so it was left out of the score.` });
    }
  }
  for (const r of s.rows) {
    if (r.band !== "red") continue;
    const v = view.product.nutr[r.n] as number;
    // Tied to the person (tester feedback 2026-12-23: a reason should say what in their health
    // profile makes it matter, not only "High sugar").
    const because = conditionsWeighing([r.n], needs, rules);
    evidence.push({
      code: "high",
      text:
        (portion
          ? `High ${NUTRIENT_LABEL[r.n].toLowerCase()}: about ${formatNutrient(r.n, v)} in ${portion.label} (${formatNutrient(r.n, p.nutr[r.n] as number)} per 100 ${unit}).`
          : `High ${NUTRIENT_LABEL[r.n].toLowerCase()}: ${formatNutrient(r.n, v)} per 100 ${unit}.`) +
        (because ? ` Your health profile includes ${because}, which is why this counts more for you.` : ""),
    });
  }
  if (s.capped) {
    // "priority": which nutrient, and which of the person's conditions makes it count most.
    const top = s.rows.filter((r) => r.band === "red" && r.weight >= 2).map((r) => r.n);
    const topWhy = conditionsWeighing(top, needs, rules);
    evidence.push({
      code: "capped",
      text:
        s.capReason === "extreme"
          ? `Score capped at ${s.cap}% because ${joinNames(s.extreme)} is more than twice the "high" level.`
          : s.capReason === "red"
            ? `Score capped at ${s.cap}% because ${joinNames(s.red)} is high: a product with a red value isn't rated a good match.`
            : s.capReason === "coverage"
              ? `Score capped at ${s.cap}% because only ${s.rows.length} of the nutrients it depends on ${s.rows.length === 1 ? "is" : "are"} on record.`
            : top.length && topWhy
              ? `Score capped at ${s.cap}% because ${joinNames(top)} ${top.length === 1 ? "is" : "are"} high, and your health profile (${topWhy}) makes ${top.length === 1 ? "it" : "them"} count most.`
              : `Score capped at ${s.cap}% because a nutrient that matters most for you is high.`,
    });
  }
  if (!hasValue(p.nutr.sugars_g) && fatDominant(p) && !s.missing.some((m) => m.n === "sugars_g"))
    evidence.push({ code: "note", text: "Sugar isn't on the label. Fat gives almost all of this product's energy, so there is little room for sugar, and it was left out of the score." });
  // Ingredient signals, positive nutrients and portion notes (signals.ts).
  const sig = evaluateSignals(p, needs, rules);
  if (sig.block) status = "not_suitable";
  if (sig.caution && status === "scored") status = "caution";
  evidence.push(...sig.concerns);
  hits.push(...sig.hits);
  // What the name and category say (Retest 1 N2, P3-15): "Peanut Butter" for a peanut allergy,
  // "Curry Chicken" for a vegetarian, an energy drink's caffeine.
  const inferred = inferFromName(p, needs, rules, { hits, flags: [...sig.flags, ...sig.noted] });
  if (inferred.notSuitable) status = "not_suitable";
  // A likely concern from the name is a reason, not a blank: it turns "Not enough data" into
  // Caution too (Retest 2 R3: Kings Cooking Margarine was "Not enough data" for cholesterol).
  if (inferred.caution && (status === "scored" || status === "insufficient")) status = "caution";
  // A likely allergen from the name leads: it decides the verdict (Retest 1 N2).
  evidence.unshift(...inferred.evidence.filter((e) => e.code === "allergen" || e.code === "intolerance"));
  evidence.push(...inferred.evidence.filter((e) => e.code !== "note" && e.code !== "allergen" && e.code !== "intolerance"));
  hits.push(...inferred.hits);
  // The rest of the label: carbohydrate, sodium in mg, trans fat, potassium… (extended.ts).
  const ext = evaluateExtended(p, needs, rules, { plainWater, flags: sig.flags, scored: view });
  if (ext.block) status = "not_suitable";
  if (ext.caution && status === "scored") status = "caution";
  evidence.unshift(...ext.lead);
  // A sugary drink with diabetes, prediabetes or weight loss (fix list 2026-11-28 P1-1). Values
  // that can't be right come first: such a record is Data under review instead (below).
  if (ext.sugaryBlock && issues.length === 0) {
    status = "not_suitable";
    evidence.unshift(ext.sugaryBlock);
  }
  evidence.push(...ext.concerns);
  for (const t of ext.incomplete) evidence.push({ code: "missing", text: t });
  // Water has nothing to limit: an empty panel isn't "not enough data". A panel on record
  // still counts (so a mis-entered value shows).
  let score = plainWater ? (s.score !== null && s.missingWeight < rules.missingWeightLimit ? s.score : 100) : s.score;
  // Ingredient signals and the rest of the label share the same bounds.
  const limits = rules.positives ?? POSITIVE_RULES;
  const bonus = Math.min(limits.maxBonus, sig.bonus + ext.bonus);
  const penalty = Math.min(limits.maxPenalty, sig.penalty + ext.penalty + inferred.penalty);
  if (score !== null) {
    // A bonus never lifts a capped score above the cap; a penalty applies after the cap.
    score = Math.min(100, score + bonus);
    if (s.capped && s.cap !== null) score = Math.min(score, s.cap);
    score = Math.max(0, score - penalty);
  }
  // Water for someone limiting salt: high or unknown sodium keeps it below Good (audit M5).
  let capped = s.capped;
  if (ext.cap !== null && score !== null && score > ext.cap) {
    score = ext.cap;
    capped = true;
    if (ext.capText) evidence.push({ code: "capped", text: ext.capText });
  }
  // Retest 3 S3: Coca-Cola and Pepsi (10.6 g sugar per 100 ml, 35 to 48 g a bottle) had a "Good"
  // general rating, which is all a guest sees. A drink over 5 g sugar per 100 ml is at most Fair
  // for everyone.
  const drinkSugar = p.nutr.sugars_g;
  const sugaryCap = rules.anyRedCap ?? ANY_RED_CAP;
  if (!plainWater && p.kind === "drink" && hasValue(drinkSugar) && drinkSugar > SUGARY_DRINK_GENERAL && score !== null && score > sugaryCap) {
    score = sugaryCap;
    capped = true;
    evidence.push({ code: "capped", text: `Score capped at ${sugaryCap}% because a drink with more than ${SUGARY_DRINK_GENERAL} g sugar per 100 ml isn't rated Good.` });
  }
  // Live check 2026-12-10 (rules 2026.12.2): Golden Penny Mayonnaise (750 kcal, 81.5 g fat and
  // 12.23 g saturated fat per 100 g, all shown as High, and no salt value) had a "Good" general
  // rating. Two things let it through, and neither may lift a product to Good:
  // - a value the score depends on is missing and was left out (a gap isn't a pass);
  // - it is rated per portion, where a spoonful looks fine, while two or more of its values are
  //   High per 100 g, which is what the traffic lights beside the rating show.
  //
  // Re-audit of 2026-12-10 (rules 2026.12.3): at the cap of 70 the same mayonnaise read "Fair".
  // Two or more values High per 100 g, on a record rated per portion or with a gap in it, is
  // Poor: the rating can't say better than the traffic lights beside it.
  const gapCap = rules.anyRedCap ?? ANY_RED_CAP;
  if (!plainWater && score !== null) {
    const highPer100 = NUTRIENTS.filter((n) => hasValue(p.nutr[n]) && band(p.nutr[n] as number, p.kind, n, rules) === "red");
    const gap = s.missing.length ? `there is no ${joinNames(s.missing.map((m) => m.n))} value on record` : null;
    const [limit, why] =
      highPer100.length >= 2 && (portion || gap)
        ? [HIGH_PER_100_CAP, `${joinNames(highPer100)} are high per 100 ${unit}${gap ? `, and ${gap}` : ", even though one portion is small"}`]
        : gap
          ? [gapCap, `${gap}: a product with a gap in its label isn't rated Good`]
          : [null, null];
    if (limit !== null && score > limit) {
      score = limit;
      capped = true;
      evidence.push({ code: "capped", text: `Score capped at ${limit}% because ${why}.` });
    }
  }
  // Rules 2026.12.5: with no sugar or salt value, the ingredient list says what the number
  // can't. Sugar among the first three ingredients, salt among them, or a seasoning cube (about
  // half salt) with no salt value: rated as high in it, so at most Poor.
  if (!plainWater && score !== null) {
    for (const m of s.missing) {
      const cube = m.n === "salt_g" && p.categoryId === "seasoning-cubes";
      const rank = m.n === "sugars_g" ? leadingSugar(p.ingredients) : m.n === "salt_g" ? leadingSalt(p.ingredients) : 0;
      if (!cube && !rank) continue;
      const word = NUTRIENT_LABEL[m.n].toLowerCase();
      evidence.push({
        code: "high",
        text: cube
          ? "No salt value on record, and a seasoning cube is about half salt: it is rated as high in salt."
          : `No ${word} value on record, and ${m.n === "sugars_g" ? "sugar" : "salt"} is ingredient number ${rank}: it is rated as high in ${m.n === "sugars_g" ? "sugar" : "salt"}.`,
      });
      if (score > HIGH_PER_100_CAP) {
        score = HIGH_PER_100_CAP;
        capped = true;
        evidence.push({ code: "capped", text: `Score capped at ${HIGH_PER_100_CAP}% because there is no ${word} value on record and the ingredient list says there is a lot of it.` });
      }
    }
  }
  // No proof this is the Nigerian recipe (fix plan P0-01): a note about the data, shown first,
  // apart from the health verdict (Retest 1 N4: "Caution" is kept for health reasons, so plain
  // water isn't "Caution 70%").
  const originUnconfirmed = product.origin === "unconfirmed";
  const sodium = water ? waterSodiumConcern(water, p, needs) : null;
  const waterCap = rules.anyRedCap ?? ANY_RED_CAP;
  if (sodium && score !== null && score > waterCap) {
    score = waterCap;
    capped = true;
    evidence.push({
      code: "capped",
      text:
        sodium === "high"
          ? `Score capped at ${waterCap}% because this water has over 200 mg of sodium per litre and you limit salt.`
          : `Score capped at ${waterCap}% because soda water usually has added sodium, there's no sodium value on record, and you limit salt.`,
    });
  }

  if (water) {
    // Water's own lines lead; they replace the generic "no conflicts" line. Never "Recommended"
    // to someone it isn't suitable for (a water allergy or avoid word).
    // Tonic, flavoured and coconut water keep their notes (why they aren't plain water).
    if (status !== "not_suitable" || !plainWater) evidence.push(...waterEvidence(water, p, needs));
    // The water exception, said out loud (fix list 2026-11-28 P1-3: Aquarina, with no list and
    // no panel, was "Good match 100%" while any other product with a gap can't be rated Good).
    if (plainWater && water.implied && s.score === null)
      evidence.push({
        code: "data",
        text: "Rated as plain, unflavoured water: there is no ingredient list or nutrition panel on record, and plain water has nothing to limit. Check the pack says only water, with no flavour, sugar or sweetener.",
      });
  } else if (!evidence.length) {
    evidence.push({ code: "clear", text: "No conflicts found in the data checked. This is not a guarantee of safety." });
  }
  if (foreign && !checksSomething)
    evidence.push({
      code: "note",
      text: read
        ? `The ingredient list on record is in ${foreign}. Its ingredients were read from a machine translation that NutriLens staff haven't confirmed yet.`
        : `The ingredient list on record is in ${foreign}, so its ingredients (additives, trans fat and so on) weren't checked.`,
    });
  evidence.push(...sig.notes);
  evidence.push(...inferred.evidence.filter((e) => e.code === "note"));
  evidence.push(...ext.notes);
  if (!water) evidence.push(...drinkEvidence(p, needs, rules.thresholds.drink.sugars_g[0], rules.thresholds.drink.sugars_g[1]));

  // Where the data falls short, said on the result itself (fix plan P0-01, P0-04, P0-08).
  if (originUnconfirmed) evidence.unshift({ code: "data", text: ORIGIN_WARNING });
  if (typicalList && !checksSomething && !diets.length) evidence.push({ code: "data", text: TYPICAL_LIST_TEXT });
  for (const n of zeros.notes) evidence.push({ code: "data", text: n });
  if (product.allergensReviewed === false && (p.allergyAdvice || p.mayContain))
    evidence.push({
      code: "data",
      text: "The allergen and \"may contain\" information here comes from imported data that NutriLens staff haven't reviewed yet. Check the pack.",
    });
  // Values that can't be right: no score until staff check them (fix plan P0-05). An allergen
  // that was found still says Not suitable: that answer doesn't depend on the bad values.
  const underReview = issues.length > 0;
  if (underReview && status !== "not_suitable") {
    status = "insufficient";
    // No score, so no "Score capped at…" lines either.
    for (let i = evidence.length - 1; i >= 0; i--) if (evidence[i]?.code === "capped") evidence.splice(i, 1);
    evidence.unshift({ code: "data", text: UNDER_REVIEW_TEXT }, ...issues.map((t) => ({ code: "data" as const, text: t })));
  }

  const noScore = status === "not_suitable" || status === "insufficient";
  // No score shown, so no "Score capped at…" lines either (a Not suitable sugary drink said
  // "Score capped at 40%" next to no score).
  if (noScore) for (let i = evidence.length - 1; i >= 0; i--) if (evidence[i]?.code === "capped") evidence.splice(i, 1);
  return {
    rulesVersion: rules.version,
    engineVersion: DEFAULT_RULES.version,
    personal: isPersonal(needs),
    status,
    score: noScore ? null : score,
    capped,
    unchecked: unknownNeed || (checksSomething && (p.ingredients.length === 0 || !!foreign || typicalList)) || (diets.length > 0 && (p.ingredients.length === 0 || typicalList)),
    evidence,
    hits: [...new Set(hits)],
    bonus: noScore ? 0 : bonus,
    penalty: noScore ? 0 : penalty,
    flags: sig.flags,
    ...(underReview ? { underReview: true } : {}),
    ...(ext.incomplete.length ? { incomplete: ext.incomplete } : {}),
    ...(originUnconfirmed ? { originUnconfirmed: true } : {}),
    ...(portion ? { portion: { size: portion.size, unit: "g" as const, label: portion.label } } : {}),
  };
}

const TYPICAL_LIST_TEXT = "The ingredients shown are the usual recipe for this product, not read from its pack. Check the pack.";

/** What a parent should check on baby food and formula (fix plan P3-05). */
function babyFoodNotes(p: Product): Evidence[] {
  const text = matchText(p.ingredients).toLowerCase();
  const out: Evidence[] = [
    {
      code: "note",
      text: "For babies: check the age on the pack. Under 6 months, only breast milk or a NAFDAC-registered infant formula (not follow-on or growing-up milk). Under 1 year, no honey, no added salt and no added sugar.",
    },
  ];
  if (/\bhoney\b/.test(text)) out.push({ code: "ingredient", text: "Contains honey: never for a baby under 1 year (botulism risk)." });
  if (/\b(?:sugar|sucrose|glucose syrup|corn syrup|dextrose)\b/.test(text)) out.push({ code: "ingredient", text: "Contains added sugar: not recommended for children under 2." });
  if (/\bsalt\b/.test(text)) out.push({ code: "ingredient", text: "Contains added salt: babies' kidneys can't cope with much salt." });
  return out;
}

/**
 * True when the allergy, intolerance and avoid-word checks couldn't run (no ingredient list, or
 * one we can't read) for someone who has some. Results stored before 2026.11.6 have no
 * `unchecked` field; their evidence says so instead.
 */
export function isUnchecked(a: Pick<Assessment, "unchecked" | "evidence">): boolean {
  if (typeof a.unchecked === "boolean") return a.unchecked;
  return a.evidence.some((e) => e.code === "missing_blocking" && /checked against your allergies/.test(e.text));
}

/** True if this single ingredient matches any active sensitivity or avoid word (for highlighting). */
export function ingredientConflicts(ingredient: string, needs: HealthNeeds, rules: RulesConfig = DEFAULT_RULES): boolean {
  const text = matchText([ingredient]);
  const custom = (needs.customAvoid ?? []).map((w) => w.replace(/\*/g, ""));
  for (const id of needs.sensitivities) {
    const lex = rules.lexicons[id] ?? DEFAULT_RULES.lexicons[id];
    if (!lex) continue;
    if (findTerms(text, lex.terms, lex.exclusions).length) return true;
    if (findTerms(text, lex.possible, lex.exclusions).length) return true;
  }
  for (const { concept } of avoidedConcepts(custom, needs)) {
    const r = checkConcept(concept, text, "", wordLists(rules), matchNodes([ingredient]));
    if (r.contains.length || r.possible.length) return true;
  }
  return findTerms(text, custom.filter((w) => !avoidConcepts(w).length)).length > 0;
}

export type MatchLabel =
  | "Data under review"
  | "Not rated"
  | "Not suitable"
  | "Not enough data"
  | "Caution"
  | "Good match"
  | "Moderate match"
  | "Poor match";

export function matchLabel(a: Assessment): MatchLabel {
  if (a.status === "not_assessed") return "Not rated";
  if (a.underReview && a.status === "insufficient") return "Data under review";
  if (a.status === "not_suitable") return "Not suitable";
  if (a.status === "insufficient") return "Not enough data";
  if (a.status === "caution") return "Caution";
  const s = a.score ?? 0;
  return s >= 75 ? "Good match" : s >= 50 ? "Moderate match" : "Poor match";
}

/** Pass the product where there is one: a kind NutriLens doesn't rate says so, not "Not enough data". */
export function generalLabel(score: number | null, product?: Pick<Product, "categoryId">): "Good" | "Fair" | "Poor" | "Not enough data" | "Not rated" {
  if (product && notAssessed(product)) return "Not rated";
  if (score === null) return "Not enough data";
  return score >= 75 ? "Good" : score >= 50 ? "Fair" : "Poor";
}
