import { LEXICONS } from "./lexicons";
import { POSITIVE_RULES, SIGNAL_EFFECTS, SIGNAL_LEXICONS } from "./signals";
import type { RulesConfig } from "./types";
import { ANY_RED_CAP } from "./types";

/**
 * Rules version 2026.12.6 (the product owner's decision of 2026-12-27): baby food is rated, by the
 * rules for babies and toddlers whoever looks at it. Infant formula and follow-on milk are checked
 * against allergies and diet and get no score. Alcohol is no longer in the catalogue.
 *
 * Rules version 2026.12.5 (the product owner's decision of 2026-12-24): a product is rated even
 * when its salt or its sugar value is missing. The missing value counts like any other gap: no
 * score only when both are missing, or when the one missing is what the person's condition turns
 * on (salt with high blood pressure, sugar with diabetes). The rating is never Good; with sugar
 * or salt among the first three ingredients, or for a seasoning cube with no salt value, it is
 * at most Poor ("rated as high in…"); and such a product is never offered as a better option.
 * This reverses 2026.12.4 and the no-score parts of 2026.12.1 (drinks) and 2026.12.3 (cubes).
 * Needs dietitian sign-off.
 *
 * Rules version 2026.12.4 (priority fix list of 2026-12-10, item 4): a product with no salt or
 * no sugar value on record has no score ("Not enough data"), for a guest as for a profile; the
 * fat-dominant case (a margarine with no sugar on its label) is unchanged. Before, the gap was
 * left out and the score capped at Fair. Needs dietitian sign-off.
 *
 * Rules version 2026.12.3 (re-audit of 2026-12-10): two or more values High per 100 g, on a
 * record rated per portion or with a missing value, is at most Poor (45): the mayonnaise still
 * read "Fair" at 70. Seasoning cubes have a salt floor (30 g per 100 g) and no score without a salt value, and salt as the first
 * ingredient with under 1 g on record is "Data under review" (a Maggi cube at 0.8 g salt
 * per 100 g was rated Good). "Better, but not a perfect match" also shows, when no score in the
 * category is clearly higher, a product a quarter lower in something the scanned one has too much
 * of and no worse in anything that matters as much to the person. Needs dietitian sign-off.
 *
 * Rules version 2026.12.2 (live check of 2026-12-10): a score that left out a missing value, or a
 * per-portion score for a food with two or more values High per 100 g, is at most Fair (a
 * mayonnaise with no salt value and 81.5 g of fat was "Good"). "Better, but not a perfect match"
 * never offers a drink with sweeteners to someone watching sugar, nor a record with no proof it
 * is the Nigerian recipe when the scanned product is a sugary drink.
 *
 * Rules version 2026.12.1 (recommendation audit of 2026-12-04): a drink with no sugar value on
 * record has no score (it scored up to 100 on fat, saturates and salt); 0 g of saturated fat next
 * to 5 g of fat or more is a blank, not a value; a chocolate drink powder outside 300 to 560 kcal
 * per 100 g is Data under review (an "as prepared" panel among powders). Options: when the scanned
 * product has no score, only a Good match is offered and never a sugary drink; no comparisons
 * with values that are under review; a drink with no fat isn't recommended for being low in fat.
 *
 * Rules version 2026.11.30 (fix list of 2026-11-28): a drink over 5 g sugar per 100 ml, or over
 * 25 g in one serving, is Not suitable with diabetes, prediabetes or weight loss (it was a Poor
 * match, with "Diabetes: sugar medium"); a result with no score shows no "Score capped" lines;
 * plain water with nothing on record says it was rated as plain water. Options: when nothing
 * passes every check, up to 3 better products as "Better, but not a perfect match", and water or
 * unsweetened drinks as swaps for a sugary drink.
 *
 * Rules version 2026.11.29 (after Retest 4, 2026-11-27): with no ingredient list, a diet
 * (halal, vegetarian, vegan) is "Not enough data" as allergies are (the name check still applies);
 * a Coca-Cola or Pepsi cola counts as caffeinated from its brand when the name shown leaves the
 * brand out ("Zero Sugar" by Coca-Cola).
 *
 * Rules version 2026.11.28 (after Retest 3, 2026-11-26): sugary drinks count for heart disease,
 * gout and fatty liver as for diabetes (Moderate above 2.5 g per 100 ml, Poor when high or over
 * 25 g a drink), and such drinks are never options for them; caffeine lowers the heart disease
 * score; a drink over 5 g sugar per 100 ml is at most Fair for everyone; a missing sugar value
 * doesn't block a product whose energy comes almost all from fat; a spread over twice the
 * saturated-fat "high" level per 100 g is Poor for cholesterol and heart disease; one caffeine
 * reason, not two.
 *
 * Rules version 2026.11.27 (after Retest 2, 2026-11-25): sugar can't be 0 when it is one of the
 * first three ingredients (Data under review, never an option); the name and category also speak
 * for gout (malt drinks, beer), cholesterol and heart disease (margarine: likely trans fat) and
 * halal and vegetarian (gummy sweets: likely gelatine), as Caution or Not suitable; the fluid
 * note names dialysis only with kidney disease; notes no longer contradict the verdict.
 *
 * Rules version 2026.11.26 (after Retest 1, 2026-11-25): the name and category are evidence
 * (infer.ts: "Likely contains peanut: the name says…"); alcoholic drinks are Not suitable for
 * pregnancy, breastfeeding, halal, babies, fatty liver and gout; category ranges for calories,
 * carbohydrate and serving; carbohydrate per serving for diabetes; sugary drinks at most
 * Moderate (Poor over 25 g a drink) with diabetes; the recipe warning is a data note, not a
 * verdict; sweetener notes for diabetes; per-portion "look for" targets.
 *
 * Rules version 2026.11.25 (fix plan, 2026-11-25): safety first.
 * - Data quality (quality.ts): records that fail a plausibility check are "Data under review"
 *   with no score (P0-05); a 0 that is unlikely for the category is treated as not on the label
 *   (P0-04); a record with no proof it is the Nigerian product is Caution, "Check the pack" (P0-01).
 * - Alternatives must pass every limit of the person's conditions, not only beat the scanned
 *   product: for diabetes a drink must itself be low in sugar (P0-02).
 * - The rest of the label (extended.ts): carbohydrate for diabetes, prediabetes, weight and low
 *   carb (P0-03, P2-18); sodium in mg, trans fat, cholesterol, potassium, phosphorus, protein,
 *   caffeine and alcohol where the condition needs them (P2-19…P2-24), each check that can't
 *   run named by condition (P2-27), and one line per condition (P2-26).
 * - Foods eaten a little at a time (seasoning cubes, spreads, tomato paste, sugar) are scored
 *   per portion (portion.ts, P0-09).
 * - New conditions, life stages and diets (P3): prediabetes, type 1 diabetes, pregnancy,
 *   breastfeeding, babies and toddlers, sickle cell, G6PD deficiency, peptic ulcer, reflux,
 *   gout, IBS, anaemia, older adults, halal, vegetarian, vegan and low carb.
 * Thresholds are NutriLens guidance from WHO and FSA sources, listed per condition in
 * rule-sources.ts. Clinical sign-off by a registered dietitian is a launch gate.
 *
 * Rules version 2026.11.11 (2026-11-23): the product side. Each ingredient is read with its own
 * sub-ingredients, so a word that doesn't say what it is ("vegetable oil", "gelatine") isn't a
 * possible source when its own ingredient says it is something else ("(sunflower)", "(beef)").
 * A list the engine can't read can carry a machine reading in English (Product.reading): what
 * the reading finds counts, finding nothing isn't a pass, and the product is never an option.
 *
 * Rules version 2026.11.10 (2026-11-23): the shared vocabulary (vocabulary.ts). A person's avoid
 * words and a product's label are both read into concepts with levels: meat and its kinds (pork,
 * beef, poultry, lamb and goat), palm oil, and single grains and nuts under gluten and tree
 * nuts. A word that doesn't say which member it is ("gelatine", "mixed nuts", "vegetable oil")
 * is a possible source: Caution. A word that names a concept is no longer also matched letter
 * for letter, so the concept's exclusions hold ("meat" doesn't find "coconut meat").
 *
 * Rules version 2026.11.9 (2026-11-23): a person's own avoid word that names something with a
 * reviewed word list is checked with that list ("groundnut" finds peanuts, "dairy" finds whey,
 * "corn" finds maize starch, "sugar" finds sucrose).
 *
 * Rules version 2026.11.8 (re-audit, 2026-11-23): ingredient lists in Arabic, Chinese and other
 * scripts, in Dutch, Turkish and Indonesian, one-word foreign lists and lists in a language we
 * have no words for all count as unchecked (R1); "egg free range" is egg (R2); an unknown need
 * is reported, not a crash (R3); negative values are missing data (R5); "may contain" left in
 * stored ingredient or allergy text is a trace (R6, R7); "Trans fat 0" isn't trans fat (R8);
 * ginger beer and alcohol-free beer aren't alcohol (R9); "Barley Water" isn't plain water (R10);
 * a Caution product gets options that pass the person's checks (R11); avoid words match
 * "-ies" plurals (R12).
 *
 * Rules version 2026.11.7 (recommendation audit, medium findings): pasted nutrition panels
 * aren't read as ingredients (M1); vitamin phosphates (M2), flavour names and solvent alcohols
 * (M3) aren't signals; a hydrogenated fat counts once (M4); water with high or unknown sodium
 * isn't Good for people limiting salt (M5); a score needs 3 nutrients to be Good (M6); results
 * say when the allergy checks couldn't run (M7); "may contain" statements in the ingredient text
 * are traces (M8); stored versions get the built-in signal words and effects per signal, and
 * results record the engine version (M9); pack notes only for single-serve packs (M10).
 *
 * Rules version 2026.11.6 (recommendation audit, 2026-11-20): condition weights add to the
 * general weights instead of replacing them (H1); alternatives must be at least a Moderate
 * match and no worse on the general score (H2, H3); ingredient lists in other languages count
 * as unchecked (C1); an allergy statement's bare "nuts" means tree nuts (C2); plain flour,
 * noodles, pasta and bread are a possible gluten source (C3).
 *
 * Rules version 2026.11.5 uses the whole label, not only five nutrients: ingredient signals
 * (trans fat, phosphate and potassium additives, added fructose, alcohol, caffeine,
 * sweeteners, ultra-processing markers), ingredient order, fibre, carbohydrate quality,
 * protein and per-pack notes. See signals.ts and docs/recommendation-algorithm.md.
 *
 * Rules version 2026.11.12 (2026-11-23): alcoholic drinks, supplements and medicines, and baby
 * food are not rated at all (scope.ts): no score, no traffic lights, no options. No threshold,
 * weight or word list changes, so every other result is the same as under 2026.11.11.
 *
 * Rules version 2026.11.4 adds mustard, celery, lupin, sulphites, maize and PKU (aspartame);
 * fructose, MSG and caffeine sensitivities; and high cholesterol, heart disease, kidney
 * disease and fatty liver. Weights follow WHO limits (salt < 5 g/day, saturated fat and free
 * sugars < 10% of energy). Needs dietitian sign-off like the rest.
 *
 * Rules version 2026.11.3 — prototype rules (2026-11-16), the full allergen list (Phase 2),
 * Phase 4's lexicon expansion (technical names, E-numbers, "possible source" terms), and
 * joined spellings ("wholewheat", "soyabean", "milkfat") with their exclusions.
 *
 * Fat, saturates, sugars and salt thresholds are the UK FSA front-of-pack values.
 * Energy thresholds are NutriLens guidance (the FSA sets none).
 * Local-language terms (marked "(local)") must be confirmed by native speakers before launch. Clinical sign-off by a registered dietitian is a launch gate.
 */
export const DEFAULT_RULES: Readonly<RulesConfig> = Object.freeze<RulesConfig>({
  version: "2026.12.6",
  thresholds: {
    food: {
      sugars_g: [5, 22.5],
      fat_g: [3, 17.5],
      saturates_g: [1.5, 5],
      salt_g: [0.3, 1.5],
      energy_kcal: [150, 400],
    },
    drink: {
      sugars_g: [2.5, 11.25],
      fat_g: [1.5, 8.75],
      saturates_g: [0.75, 2.5],
      salt_g: [0.3, 0.75],
      energy_kcal: [20, 60],
    },
  },
  nonFsaNutrients: ["energy_kcal"],
  conditionWeights: {
    hypertension: { salt_g: 3, saturates_g: 1 },
    diabetes: { sugars_g: 3, saturates_g: 1 },
    weight: { energy_kcal: 2, fat_g: 2, sugars_g: 2, saturates_g: 1 },
    cholesterol: { saturates_g: 3, fat_g: 1 },
    heart: { salt_g: 2, saturates_g: 2, sugars_g: 1 },
    kidney: { salt_g: 3, saturates_g: 1 },
    fatty_liver: { sugars_g: 3, saturates_g: 2, energy_kcal: 1 },
    // Rules 2026.11.25 (P3). A condition with nothing to add keeps the general weights (1).
    prediabetes: { sugars_g: 2, saturates_g: 1 },
    diabetes_t1: { sugars_g: 2, saturates_g: 1 },
    pregnancy: { sugars_g: 1, salt_g: 1 },
    breastfeeding: { sugars_g: 1 },
    infant: { sugars_g: 3, salt_g: 3 },
    sickle_cell: { sugars_g: 1, salt_g: 1 },
    g6pd: { sugars_g: 1 },
    ulcer: { fat_g: 1 },
    gerd: { fat_g: 2, saturates_g: 1 },
    gout: { sugars_g: 2 },
    ibs: { fat_g: 2 },
    anaemia: { sugars_g: 1 },
    elderly: { salt_g: 2 },
    halal: { sugars_g: 1 },
    vegetarian: { sugars_g: 1 },
    vegan: { sugars_g: 1 },
    low_carb: { sugars_g: 3, energy_kcal: 1 },
  },
  generalWeights: { sugars_g: 1, fat_g: 1, saturates_g: 1, salt_g: 1 },
  redCap: 45,
  anyRedCap: ANY_RED_CAP,
  missingWeightLimit: 2,
  alternativeMargin: 10,
  alternativeMinCompleteness: 5,
  lexicons: LEXICONS,
  signals: SIGNAL_LEXICONS,
  signalEffects: SIGNAL_EFFECTS,
  positives: POSITIVE_RULES,
});

/**
 * Brings a stored rules config (from an older version of NutriLens) up to the current list of
 * allergens and conditions: anything it doesn't mention yet gets the built-in entry. Only adds,
 * never replaces, so validateRulesConfig stays strict about removals in new drafts.
 */
export function upgradeRulesConfig(config: unknown): unknown {
  if (!config || typeof config !== "object") return config;
  const c = config as Record<string, unknown>;
  const lex = (c.lexicons && typeof c.lexicons === "object" ? c.lexicons : {}) as Record<string, unknown>;
  const cw = (c.conditionWeights && typeof c.conditionWeights === "object" ? c.conditionWeights : {}) as Record<string, unknown>;
  const sig = (c.signals && typeof c.signals === "object" ? c.signals : {}) as Record<string, unknown>;
  const eff = (c.signalEffects && typeof c.signalEffects === "object" ? c.signalEffects : {}) as Record<string, unknown>;
  // Built-in words reach stored versions too (rules 2026.11.6: "flour" for gluten, "tree nut",
  // vitamin phosphates and flavour names for the signals): each stored word list gains the
  // built-in terms, possible terms and exclusions it lacks. Only adds; an exclusion is never
  // added where the stored list has it as a term.
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const union = (a: string[], b: readonly string[], skip: string[] = []) => {
    const seen = new Set([...a, ...skip].map((x) => x.trim().toLowerCase()));
    return [...a, ...b.filter((x) => !seen.has(x.trim().toLowerCase()))];
  };
  type Words = { terms: readonly string[]; possible: readonly string[]; exclusions: readonly string[] };
  const withBuiltIn = (stored: Record<string, unknown>, built: Partial<Record<string, Words>>): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...built };
    for (const [id, st] of Object.entries(stored)) {
      const b = built[id];
      if (!b || !st || typeof st !== "object") {
        out[id] = st;
        continue;
      }
      const w = st as Record<string, unknown>;
      const terms = union(list(w.terms), b.terms);
      out[id] = { ...w, terms, possible: union(list(w.possible), b.possible), exclusions: union(list(w.exclusions), b.exclusions, terms) };
    }
    return out;
  };
  // Effects merge per need and per signal (audit M9): a stored need that predates a signal
  // still gets that signal's built-in effect. Stored values win where both have one.
  const builtEffects = DEFAULT_RULES.signalEffects ?? {};
  const signalEffects: Record<string, unknown> = {};
  for (const need of new Set([...Object.keys(builtEffects), ...Object.keys(eff)])) {
    const st = eff[need];
    const b = (builtEffects as Record<string, object | undefined>)[need] ?? {};
    signalEffects[need] = st && typeof st === "object" ? { ...b, ...st } : b;
  }
  const pos = c.positives && typeof c.positives === "object" ? (c.positives as Record<string, unknown>) : {};
  return {
    ...c,
    lexicons: withBuiltIn(lex, DEFAULT_RULES.lexicons),
    conditionWeights: { ...DEFAULT_RULES.conditionWeights, ...cw },
    signals: withBuiltIn(sig, DEFAULT_RULES.signals ?? {}),
    signalEffects,
    // Field by field, so a stored set without a newer field (per-kind pack sizes) gets it.
    positives: { ...DEFAULT_RULES.positives, ...pos },
  };
}
