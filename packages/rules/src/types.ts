export type ProductKind = "food" | "drink";

export const NUTRIENTS = ["energy_kcal", "fat_g", "saturates_g", "sugars_g", "salt_g"] as const;
export type NutrientKey = (typeof NUTRIENTS)[number];

/** Values per 100 g (food) or per 100 ml (drink). `null` = not on the label / not on record. */
export type Nutrients = Record<NutrientKey, number | null>;

export interface Product {
  id: string;
  name: string;
  brand: string;
  /** Leaf category id; alternatives are only drawn from the same category. */
  categoryId: string;
  categoryName: string;
  kind: ProductKind;
  /** Pack size in g (food) or ml (drink). */
  packSize: number;
  /** Reviewed by NutriLens staff. Only verified products can be recommended. */
  verified: boolean;
  /** Number of the 6 completeness fields present (name, brand, pack size, ingredients, nutrition panel, category). */
  completeness: number;
  ingredients: readonly string[];
  /**
   * `ingredients` is the usual recipe for this kind of product (or another market's), not read
   * from this product's pack. What it names counts (Not suitable, Caution), but finding nothing
   * isn't "no conflicts": the pack may name something the usual recipe doesn't.
   */
  ingredientsTypical?: boolean;
  /** The label's "may contain" statement, verbatim; empty string if none. */
  mayContain: string;
  /**
   * The label's "Allergy advice: contains …" statement (or the allergens Open Food Facts lists
   * as contained). Matched like an ingredient. Optional: older stored results don't have it.
   */
  allergyAdvice?: string;
  nutr: Nutrients;
  /**
   * Further label values per 100 g/ml, used for carbohydrate quality, fibre and protein
   * (see signals.ts). Optional: older stored results and fixtures don't have them, and a
   * missing value only means a bonus or note isn't given; it never blocks a score.
   */
  carbs_g?: number | null;
  protein_g?: number | null;
  fibre_g?: number | null;
  /**
   * Serving size in g or ml as printed on the label (P2-10). Used for per-portion scoring of
   * foods eaten in small amounts (seasoning cubes, spreads…) and per-serving lines.
   */
  servingSize?: number | null;
  /** The rest of the Nigerian label (P2-03…P2-13). All per 100 g/ml; null = not on the label. */
  extra?: ExtraNutrients;
  /**
   * Proof the record is the product sold in Nigeria (P0-01): a 615 barcode, a NAFDAC number or a
   * Nigerian source. "unconfirmed": may be another country's recipe. Undefined: not checked
   * (fixtures, older stored results), treated as confirmed.
   */
  origin?: "nigeria" | "unconfirmed";
  /** One trust scale (P0-07, P1-09). Undefined: derived from `verified`. */
  trust?: TrustLevel;
  /**
   * Plausibility failures (P0-05): values that can't be right. Non-empty means the record is
   * "Data under review": no score, never an option.
   */
  dataIssues?: readonly string[];
  /**
   * Allergen and "may contain" information was reviewed by staff (P0-08). False: it comes from
   * an import nobody has checked. Undefined: treated as reviewed (fixtures).
   */
  allergensReviewed?: boolean;
  /** Demo or seed data (P0-06): never searched, compared or offered. */
  demo?: boolean;
  /**
   * Sold in Nigeria as far as NutriLens knows (Retest 1 N4). False: never offered as an option.
   * Undefined: not known (fixtures), treated as sold here.
   */
  soldInNigeria?: boolean;
  /** Extra values that are a category estimate, not from the label (Retest 1 P2-11). */
  estimated?: readonly ExtraNutrientKey[];
  /**
   * A machine reading of a label NutriLens can't read itself (a list in another language, or
   * garbled text), in English, that staff haven't confirmed yet. Used only when `ingredients`
   * is unreadable: what it finds counts (Not suitable, Caution), but finding nothing isn't
   * "no conflicts", and the product is never offered as an option. A confirmed reading isn't
   * here: it replaces `ingredients`.
   */
  reading?: LabelReading;
}

/** Pack-checked by staff, auto-checked import, or community data (one scale, P1-09). */
export type TrustLevel = "pack_checked" | "auto_checked" | "community";

export const EXTRA_NUTRIENTS = [
  "sodium_mg", "trans_fat_g", "cholesterol_mg", "potassium_mg", "phosphorus_mg", "added_sugars_g", "caffeine_mg",
  "alcohol_abv", "iron_mg", "calcium_mg", "folate_ug",
  // Vitamins and minerals (2026-12-02): shown on the label table, not used for verdicts.
  "vitamin_a_ug", "vitamin_d_ug", "vitamin_e_mg", "vitamin_k_ug", "vitamin_c_mg", "thiamin_mg", "riboflavin_mg", "niacin_mg",
  "pantothenic_acid_mg", "vitamin_b6_mg", "biotin_ug", "vitamin_b12_ug", "magnesium_mg", "zinc_mg", "iodine_ug", "selenium_ug",
  "copper_mg", "manganese_mg",
] as const;
export type ExtraNutrientKey = (typeof EXTRA_NUTRIENTS)[number];
export type ExtraNutrients = Partial<Record<ExtraNutrientKey, number | null>>;

export interface LabelReading {
  /** The language of the original list, in English ("Spanish"). */
  language: string;
  ingredients: readonly string[];
  mayContain: string;
  allergyAdvice: string;
}

/**
 * Things the ingredients list can show that the nutrition panel can't (rules 2026.11.5).
 * Each has its own word list; what a match means depends on the person's conditions
 * (RulesConfig.signalEffects). Add new ids at the END (see upgradeRulesConfig).
 */
export const SIGNALS = [
  "trans_fat", "phosphate", "potassium_additive", "added_fructose", "alcohol", "caffeine", "sweetener",
  "added_sugar", "wholegrain", "ultra_processed",
  // Rules 2026.11.25 (fix plan P3): ingredients that matter for the new conditions and diets.
  "polyol", "spicy", "carbonated", "mint", "citrus", "chocolate", "fava", "gelatin", "pork", "high_mercury_fish", "liver",
  "unpasteurised", "honey", "yeast_extract", "organ_meat", "small_oily_fish", "meat", "fish_seafood", "animal_product",
  "carmine", "palm_kernel", "sodium_additive", "animal_rennet", "acidic", "lactose_source", "onion_garlic",
] as const;
export type SignalId = (typeof SIGNALS)[number];

export interface SignalLexicon {
  /** Used in sentences: "Contains {found} ({label})." */
  label: string;
  terms: readonly string[];
  /** Ingredients that only sometimes are this (e.g. "hydrogenated vegetable oil"). Half effect, no Caution. */
  possible: readonly string[];
  exclusions: readonly string[];
}

/** What a signal does for one need. `why` is shown with the evidence line. */
export interface SignalEffect {
  /** Points taken off the score (after the red cap). */
  penalty?: number;
  /** Makes the result Caution (still scored). */
  caution?: boolean;
  /** Shown as an information line only. */
  note?: boolean;
  /** Makes the result Not suitable (diets: gelatin for halal, meat for vegetarian). */
  block?: boolean;
  why: string;
}

/** "general" applies to everyone, conditions or not; conditions add to it (highest effect wins). */
export type SignalNeed = "general" | ConditionId;

export interface PositiveRules {
  /** Fibre g per 100 g/ml: [source, high] (EU claims: 3 g and 6 g per 100 g; 1.5 and 3 g per 100 kcal). */
  fibre: Record<ProductKind, readonly [number, number]>;
  /** Points added at [source, high]. */
  fibreBonus: readonly [number, number];
  /** Carbohydrate-to-fibre ratio at or below this suggests a wholegrain food (AHA 10:1 rule). */
  carbFibreRatio: number;
  /** Points when the first ingredient is a wholegrain (used when fibre isn't on the label). */
  wholegrainBonus: number;
  /** % of energy from protein: [source, high] (EU claims: 12% and 20%). */
  proteinShare: readonly [number, number];
  proteinBonus: readonly [number, number];
  /** Total bonus can't exceed this; a bonus never lifts a capped score above the cap. */
  maxBonus: number;
  /** Total ingredient penalty can't exceed this. */
  maxPenalty: number;
  /** This many different processing markers make a product "highly processed". */
  ultraProcessedMin: number;
  /**
   * Pack-level notes ("a whole pack has 40% of your daily salt") only for packs up to this size,
   * per kind (a number in versions before 2026.11.6 applies to both).
   */
  packNoteMaxSize: number | Readonly<Record<ProductKind, number>>;
}

export type ConditionId = (typeof CONDITIONS)[number];
/**
 * The EU/UK "14 allergens" (fish … lupin, sulphites), plus maize (a staple here) and
 * phenylketonuria (PKU), where aspartame must be avoided like an allergen.
 * Add new ids at the END: stored rules versions are upgraded with the built-in lexicon for
 * any id they don't have yet (see upgradeRulesConfig).
 */
export const ALLERGENS = [
  "fish", "crustaceans", "molluscs", "peanut", "tree_nuts", "milk", "egg", "gluten", "soy", "sesame",
  "mustard", "celery", "lupin", "sulphites", "maize", "phenylalanine",
  // Aquagenic urticaria. Checked against water products only (nearly every food contains water).
  "water",
] as const;
export const INTOLERANCES = ["lactose", "fructose", "msg", "caffeine"] as const;
export type AllergenId = (typeof ALLERGENS)[number];
export type IntoleranceId = (typeof INTOLERANCES)[number];
export type SensitivityId = AllergenId | IntoleranceId;
export const SENSITIVITIES: readonly SensitivityId[] = [...ALLERGENS, ...INTOLERANCES];
/**
 * Health conditions, life stages and diets (fix plan P3). Add new ids at the END: stored rules
 * versions get the built-in weights for ids they don't have (upgradeRulesConfig). "diabetes" is
 * type 2 (or unsure) so profiles saved before type 1 was split out keep their meaning.
 */
export const CONDITIONS = [
  "hypertension", "diabetes", "weight", "cholesterol", "heart", "kidney", "fatty_liver",
  "prediabetes", "diabetes_t1", "pregnancy", "breastfeeding", "infant", "sickle_cell", "g6pd", "ulcer", "gerd", "gout", "ibs",
  "anaemia", "elderly", "halal", "vegetarian", "vegan", "low_carb",
] as const;

/** How the profile groups them. */
export const CONDITION_GROUPS: Readonly<Record<"health" | "life_stage" | "diet", readonly ConditionId[]>> = {
  health: ["hypertension", "diabetes", "diabetes_t1", "prediabetes", "weight", "cholesterol", "heart", "kidney", "fatty_liver", "sickle_cell", "g6pd", "ulcer", "gerd", "gout", "ibs", "anaemia"],
  life_stage: ["pregnancy", "breastfeeding", "infant", "elderly"],
  diet: ["halal", "vegetarian", "vegan", "low_carb"],
};

export const SEXES = ["female", "male"] as const;
export type Sex = (typeof SEXES)[number];
export const GOALS = ["lose", "maintain", "gain", "muscle"] as const;
export type Goal = (typeof GOALS)[number];
export const ACTIVITY_LEVELS = ["low", "moderate", "high"] as const;
export type ActivityLevel = (typeof ACTIVITY_LEVELS)[number];

/**
 * What a person told NutriLens about themselves besides their health needs (personal nutrition
 * AI plan, 2026-12-23). Every field is optional. Used for the daily limits (targets.ts) and
 * the advice written for them; never for the allergy, intolerance or condition checks.
 */
export interface AboutYou {
  /** Whole years. */
  age?: number;
  /** Not given = not said: the calorie estimate then sits between the two formulas. */
  sex?: Sex;
  heightCm?: number;
  weightKg?: number;
  goal?: Goal;
  activity?: ActivityLevel;
}

/** Bounds a saved value must be inside (validate.ts) and the forms use. */
export const ABOUT_LIMITS = { age: [1, 110], heightCm: [50, 250], weightKg: [5, 300] } as const;

export interface HealthNeeds {
  conditions: readonly ConditionId[];
  sensitivities: readonly SensitivityId[];
  /** User-supplied words to avoid (e.g. an allergy not in our list). Treated like an allergy. */
  customAvoid?: readonly string[];
  /** Age, size, goal and activity. Optional: profiles saved before 2026-12-23 don't have it. */
  about?: AboutYou;
}

export const NO_NEEDS: HealthNeeds = Object.freeze({ conditions: [], sensitivities: [], customAvoid: [] });

export interface Lexicon {
  /** Used in sentences: "Your health profile says you have {label}." */
  label: string;
  /** Used in "sometimes made from {noun}". */
  noun: string;
  kind: "allergy" | "intolerance";
  terms: readonly string[];
  /** Ingredients sometimes derived from it (lecithin → soy). A match means Caution. */
  possible: readonly string[];
  /** Phrases removed before matching, e.g. "coconut milk" for lactose. */
  exclusions: readonly string[];
}

export type Weights = Partial<Record<NutrientKey, number>>;

export interface RulesConfig {
  version: string;
  /** [low, high] per nutrient: <= low is green, > high is red, otherwise amber. */
  thresholds: Record<ProductKind, Record<NutrientKey, readonly [number, number]>>;
  /** Nutrients whose thresholds are NutriLens guidance rather than UK FSA values. */
  nonFsaNutrients: readonly NutrientKey[];
  conditionWeights: Record<ConditionId, Weights>;
  generalWeights: Weights;
  /** Max score when a nutrient with weight >= 2 is red. */
  redCap: number;
  /**
   * Max score when any scored nutrient is red (rules 2026.11.6, audit H4): below "Good match",
   * so averaging can't hide one red value. Optional in older stored versions (ANY_RED_CAP then).
   */
  anyRedCap?: number;
  /** Missing weight at or above this means "Not enough data". */
  missingWeightLimit: number;
  /** Minimum points an alternative must beat the scanned product by. */
  alternativeMargin: number;
  alternativeMinCompleteness: number;
  lexicons: Record<SensitivityId, Lexicon>;
  /** Optional in stored versions older than 2026.11.5; the built-in values are used then. */
  signals?: Record<SignalId, SignalLexicon>;
  signalEffects?: Record<SignalNeed, Partial<Record<SignalId, SignalEffect>>>;
  positives?: PositiveRules;
}

/** Default for RulesConfig.anyRedCap: the highest "Moderate" score band, below Good (75). */
export const ANY_RED_CAP = 70;

export type Band = "green" | "amber" | "red" | "none";

/** "not_assessed": a kind of product NutriLens doesn't rate at all (scope.ts). */
export type AssessmentStatus = "scored" | "caution" | "not_suitable" | "insufficient" | "not_assessed";

export type EvidenceCode =
  | "allergen"
  | "custom_avoid"
  | "intolerance"
  | "trace"
  | "possible"
  | "missing_blocking"
  | "missing"
  | "high"
  | "capped"
  /** Something in the ingredients that matters for this person (trans fat, phosphates…). */
  | "ingredient"
  /** Information only: no effect on the status or score. */
  | "note"
  /** Raised the score: fibre, wholegrain, protein. */
  | "positive"
  /** About the data itself: origin unconfirmed, under review, a blank read as 0 (rules 2026.11.25). */
  | "data"
  | "clear";

export interface Evidence {
  code: EvidenceCode;
  text: string;
}

export interface Assessment {
  rulesVersion: string;
  /**
   * The built-in rules the code carries (DEFAULT_RULES.version). A rules version published
   * earlier is upgraded with built-in words and effects when it loads, so this says which code
   * produced the result when it differs from rulesVersion (audit M9). Optional: older results.
   */
  engineVersion?: string;
  /** True when the user declared at least one need; false = general assessment. */
  personal: boolean;
  status: AssessmentStatus;
  /** 0–100, or null when no score may be shown (allergen hit or not enough data). */
  score: number | null;
  capped: boolean;
  evidence: Evidence[];
  /** Matched terms in the ingredients (for highlighting). */
  hits: string[];
  /**
   * The allergy, intolerance and avoid-word checks couldn't run: no ingredient list, or one in
   * another language (rules 2026.11.6). Used for safety alerts (audit M7).
   */
  unchecked?: boolean;
  /** Points added for fibre, wholegrain and protein. Optional: older stored results lack it. */
  bonus?: number;
  /** Points taken off for ingredient signals (trans fat, phosphates…). */
  penalty?: number;
  /** Ingredient signals that raised a concern. */
  flags?: SignalId[];
  /** The record failed a plausibility check (P0-05): "Data under review", no score. */
  underReview?: boolean;
  /** Conditions whose check couldn't be completed, by name (P2-27): "Diabetes check incomplete…". */
  incomplete?: string[];
  /** The record may not be the Nigerian recipe (P0-01). */
  originUnconfirmed?: boolean;
  /** Scored per portion rather than per 100 g (P0-09): what the portion was. */
  portion?: { size: number; unit: "g" | "ml"; label: string };
}

export interface Alternative {
  product: Product;
  assessment: Assessment;
  reasons: string[];
  /** A near match only (fix list 2026-11-28 P0-1): why it isn't a perfect match for this person. */
  shortfall?: string[];
}
