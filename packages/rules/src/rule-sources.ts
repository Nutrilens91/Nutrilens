import { CARB_BANDS, EXTENDED_LIMITS } from "./extended";
import { PORTION_THRESHOLDS, SMALL_PORTION } from "./portion";
import type { ConditionId } from "./types";

/**
 * What each condition checks, what it can't, the thresholds and where they come from (fix plan
 * P2-25, P3-19). Shown on /rules and /rules/<condition>.
 *
 * Honesty rule: nothing here may claim a review that hasn't happened. `REVIEW.status` stays
 * "pending" until a registered dietitian (and, for sickle cell and G6PD, a clinician) signs the
 * rules off; the page then names them.
 */

export interface RuleSource {
  /** What NutriLens looks at for this condition. */
  checks: readonly string[];
  /** What it can't check from a label, said plainly. */
  notChecked: readonly string[];
  /** Thresholds in words. */
  thresholds: readonly string[];
  sources: readonly string[];
}

export const REVIEW: { status: "pending" | "signed_off"; reviewer: string | null; credentials: string | null; date: string | null } = {
  status: "pending",
  reviewer: null,
  credentials: null,
  date: null,
};

const FSA = "UK Food Standards Agency front-of-pack traffic lights (per 100 g / 100 ml)";
const WHO_DIET = "WHO Healthy diet fact sheet (2020): salt under 5 g a day, free sugars under 10% of energy, saturated fat under 10% of energy";
const WHO_SODIUM = "WHO guideline: sodium intake for adults and children (2012)";
const NAFDAC_TFA = "NAFDAC Fats and Oils Regulations 2022: industrial trans fat at most 2 g per 100 g of fat";
const KDOQI = "KDOQI Clinical Practice Guideline for Nutrition in CKD (2020)";
const [CLO, CHI] = CARB_BANDS.food;
const carbs = `Carbohydrate per 100 g: low ${CLO} g or less, high over ${CHI} g (NutriLens guidance)`;
const salt = "Salt per 100 g: low 0.3 g or less, high over 1.5 g (drinks: 0.75 g per 100 ml)";
const sugar = "Sugar per 100 g: low 5 g or less, high over 22.5 g (drinks: 2.5 g and 11.25 g per 100 ml)";
const satfat = "Saturated fat per 100 g: low 1.5 g or less, high over 5 g";
const portions = `Seasoning cubes, spreads, tomato paste, sauces and sugar are rated per portion (${Object.values(SMALL_PORTION)
  .map((r) => `${r.label}, ${r.size} g`)
  .join("; ")}): salt low ${PORTION_THRESHOLDS.salt_g[0]} g, high over ${PORTION_THRESHOLDS.salt_g[1]} g per portion`;
const ingredientsOnly = "Ingredients are matched by name only: an ingredient listed under a name NutriLens doesn't know can be missed.";

export const RULE_SOURCES: Readonly<Record<ConditionId, RuleSource>> = {
  hypertension: {
    checks: ["Salt (and sodium in mg, per serving where known)", "Saturated fat", "MSG and other sodium additives", "Caffeine (note)", "All general nutrients"],
    notChecked: ["Potassium-rich foods that may help (not on most labels)", "Your total salt for the day"],
    thresholds: [salt, portions, "An option must not be high in salt"],
    sources: [FSA, WHO_SODIUM, WHO_DIET],
  },
  diabetes: {
    checks: ["Sugar", "Total carbohydrate and fibre (net carbs)", "Added sugar where the label gives it", "Fructose syrups", "Saturated fat", "Sweeteners (note)"],
    notChecked: ["Glycaemic index (not on labels)", "Your portion size: per-serving values assume one serving or one pack"],
    thresholds: [sugar, carbs, "With no carbohydrate value, the check is incomplete and a product isn't rated Good", "An option drink must have 2.5 g sugar per 100 ml or less"],
    sources: [FSA, WHO_DIET, "American Diabetes Association Standards of Care 2025: carbohydrate counting and quality"],
  },
  diabetes_t1: {
    checks: ["Carbohydrate per serving, shown first for insulin dosing", "Sugar", "Saturated fat"],
    notChecked: ["Your insulin-to-carbohydrate ratio", "Glycaemic index"],
    thresholds: [sugar],
    sources: ["ISPAD / ADA guidance on carbohydrate counting"],
  },
  prediabetes: {
    checks: ["Sugar", "Carbohydrate", "Fructose syrups"],
    notChecked: ["Glycaemic index"],
    thresholds: [sugar, `${carbs}; milder penalty than diabetes`],
    sources: [FSA, WHO_DIET],
  },
  weight: {
    checks: ["Calories (per serving too)", "Fat", "Sugar", "Saturated fat", "Fibre and protein count in favour", "Highly processed ingredients"],
    notChecked: ["How filling a food is", "Your daily calorie needs"],
    thresholds: ["Calories per 100 g: low 150 kcal or less, high over 400 kcal (NutriLens guidance)", sugar],
    sources: [FSA, "WHO non-sugar sweetener guideline (2023)", "EU Regulation 1924/2006 (fibre and protein claims)"],
  },
  cholesterol: {
    checks: ["Saturated fat", "Fat", "Trans fat where the label gives it", "Partially hydrogenated oils in the ingredients", "Palm kernel and coconut oil", "Cholesterol where the label gives it"],
    notChecked: ["Trans fat on labels that don't list it (the ingredients are checked instead)"],
    thresholds: [satfat, `Trans fat: over ${EXTENDED_LIMITS.transFatG} g per 100 g, or over ${EXTENDED_LIMITS.transFatShareOfFat}% of the fat`, `Cholesterol: over ${EXTENDED_LIMITS.cholesterolMg} mg per 100 g`],
    sources: [FSA, NAFDAC_TFA, "WHO REPLACE trans fat action package"],
  },
  heart: {
    checks: ["Salt and sodium", "Saturated fat", "Sugar", "Trans fat and hydrogenated oils", "Cholesterol where given", "Caffeine (note)"],
    notChecked: ["Your medicines (some interact with grapefruit or potassium salts)"],
    thresholds: [salt, satfat, `Trans fat: over ${EXTENDED_LIMITS.transFatG} g per 100 g`],
    sources: [FSA, NAFDAC_TFA, WHO_DIET],
  },
  kidney: {
    checks: ["Salt and sodium", "Potassium and phosphorus where the label gives them", "Phosphate additives (E338–E452) in the ingredients", "Potassium salts used in low-salt products", "Protein (shown; your stage decides your limit)"],
    notChecked: ["Potassium and phosphorus when the label doesn't give them: the result says so by name", "Your stage of kidney disease and dialysis plan"],
    thresholds: [salt, `Potassium: over ${EXTENDED_LIMITS.potassiumMg} mg per 100 g`, `Phosphorus: over ${EXTENDED_LIMITS.phosphorusMg} mg per 100 g`],
    sources: [KDOQI, "WHO salt substitute guideline (2025): not for people with kidney disease", FSA],
  },
  fatty_liver: {
    checks: ["Sugar and fructose syrups", "Saturated fat", "Calories", "Alcohol", "Highly processed ingredients"],
    notChecked: ["Your total alcohol intake"],
    thresholds: [sugar, satfat],
    sources: ["EASL–EASD–EASO clinical practice guideline on MASLD (2024)", FSA],
  },
  pregnancy: {
    checks: ["Alcohol (Not suitable)", "Caffeine (per serving where given)", "Liver products (vitamin A)", "High-mercury fish", "Unpasteurised milk and cheese", "Folate in favour"],
    notChecked: ["Food hygiene (raw eggs, undercooked meat)", "Your supplements"],
    thresholds: [`Caffeine: over ${EXTENDED_LIMITS.caffeinePerServingMg} mg in one serving is flagged; under 200 mg a day in total`],
    sources: ["WHO recommendations on antenatal care (2016)", "NHS: foods to avoid in pregnancy"],
  },
  breastfeeding: {
    checks: ["Alcohol", "Caffeine"],
    notChecked: ["Medicines passing into breast milk"],
    thresholds: ["Caffeine under about 200–300 mg a day"],
    sources: ["NHS / CDC breastfeeding diet guidance"],
  },
  infant: {
    checks: ["Added sugar and salt (strict weights)", "Honey (Caution)", "Caffeine and sweeteners", "Choking-risk foods (whole nuts, popcorn, hard sweets)", "Baby food: the same strict limits, with age-specific notes (infant formula is checked for allergies, not scored)"],
    notChecked: ["The age on the pack", "Whether a formula suits your baby", "Texture for your child's stage"],
    thresholds: [sugar, salt],
    sources: ["WHO infant and young child feeding guidance", "International Code of Marketing of Breast-milk Substitutes"],
  },
  sickle_cell: {
    checks: ["Sugary, caffeinated and alcoholic drinks (hydration)", "Salt", "Iron fortification (note)", "Folate in favour"],
    notChecked: ["Your hydration and fluid needs", "Iron overload from transfusions"],
    thresholds: [sugar],
    sources: ["Drafted from general guidance; needs a haematologist's sign-off"],
  },
  g6pd: {
    checks: ["Fava (broad) beans", "Quinine (tonic water)"],
    notChecked: ["Medicines and other triggers on your doctor's list", "Ingredients listed under names NutriLens doesn't know"],
    thresholds: ["Any trigger ingredient makes the result Caution"],
    sources: ["Drafted from general guidance; needs a clinician's trigger list"],
  },
  ulcer: {
    checks: ["Caffeine", "Alcohol", "Hot spices (pepper, chilli)", "Acidic ingredients (note)"],
    notChecked: ["Medicines such as NSAIDs", "How spicy a food actually is"],
    thresholds: ["Each trigger takes points off or adds Caution"],
    sources: ["General gastroenterology guidance; needs dietitian sign-off"],
  },
  gerd: {
    checks: ["Caffeine", "Fizzy drinks", "Chocolate", "Mint", "Spice", "Citrus", "Fat", "Alcohol"],
    notChecked: ["Meal size and timing"],
    thresholds: ["Fat per 100 g weighted double", "Each trigger takes points off"],
    sources: ["ACG clinical guideline for GERD (2022)"],
  },
  gout: {
    checks: ["Fructose syrups", "Alcohol", "Beer, malt and yeast extract", "Organ meats", "Sardines, anchovies and crayfish"],
    notChecked: ["Purine amounts (not on labels)"],
    thresholds: ["Each purine-rich ingredient takes points off; organ meat and alcohol add Caution"],
    sources: ["ACR guideline for the management of gout (2020)"],
  },
  ibs: {
    checks: ["Sorbitol and other polyols (Caution)", "Fructose syrups", "Lactose (note)", "Onion and garlic (note)", "Fat"],
    notChecked: ["Amounts of each FODMAP (not on labels)", "Your own triggers"],
    thresholds: ["Polyols: Caution", "Fat per 100 g weighted double"],
    sources: ["Monash University low-FODMAP guidance", "BSG guidelines on IBS (2021)"],
  },
  anaemia: {
    checks: ["Iron in favour where the label gives it", "Tea and coffee with meals (note)"],
    notChecked: ["Vitamin C and iron absorption from the whole meal", "The cause of your anaemia"],
    thresholds: [`Iron: ${EXTENDED_LIMITS.ironMg} mg per 100 g or more is a source (15% of the reference intake)`],
    sources: ["EU Regulation 1169/2011 nutrient reference values"],
  },
  elderly: {
    checks: ["Salt (weighted double)", "Sodium additives (note)", "Protein, fibre and calcium in favour"],
    notChecked: ["Texture and how easy it is to chew or swallow"],
    thresholds: [salt, `Calcium: ${EXTENDED_LIMITS.calciumMg} mg per 100 g or more is a source`],
    sources: [FSA, WHO_DIET],
  },
  halal: {
    checks: ["Pork, lard and pork products (Not suitable)", "Gelatine, E441 (Not suitable unless marked halal)", "Alcohol (Not suitable)", "Carmine, E120 (Not suitable)", "Animal rennet (Caution)", "Halal marks shown as a badge"],
    notChecked: ["How meat was slaughtered", "Cross-contamination in the factory"],
    thresholds: ["Any listed ingredient decides the result"],
    sources: ["Drafted from common halal certification criteria; needs review by a halal certifier"],
  },
  vegetarian: {
    checks: ["Meat and meat extracts", "Fish and seafood, including crayfish", "Gelatine", "Animal rennet", "Carmine"],
    notChecked: ["Ingredients that can be animal or plant (natural flavouring, E471): Caution, check the pack"],
    thresholds: ["Any listed ingredient makes it Not suitable"],
    sources: ["Vegetarian Society definitions"],
  },
  vegan: {
    checks: ["Everything checked for vegetarian", "Milk, whey, casein and lactose", "Egg", "Honey and beeswax", "Shellac (E904) and carmine (E120)"],
    notChecked: ["Processing aids not on the label", "Ingredients that can be animal or plant: Caution"],
    thresholds: ["Any listed ingredient makes it Not suitable"],
    sources: ["The Vegan Society definition"],
  },
  low_carb: {
    checks: ["Carbohydrate per serving", "Sugar"],
    notChecked: ["Your daily carbohydrate target"],
    thresholds: [`${carbs}: high is Poor, medium takes points off`],
    sources: ["NutriLens guidance; needs dietitian sign-off"],
  },
};

export const GENERAL_RULES: RuleSource = {
  checks: ["Sugar, fat, saturated fat and salt (equal weights)", "Calories (guide band)", "Trans fat and highly processed ingredients", "Fibre and protein in favour"],
  notChecked: ["Vitamins and minerals except where a condition uses them", "Portion size, except for foods eaten a little at a time", ingredientsOnly],
  thresholds: [sugar, salt, satfat, portions],
  sources: [FSA, WHO_DIET],
};
