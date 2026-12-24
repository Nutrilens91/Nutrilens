import { LEXICONS } from "./lexicons";
import { findTerms } from "./lexicon";
import { matchText } from "./ingredients";
import type {
  ConditionId,
  Evidence,
  HealthNeeds,
  PositiveRules,
  Product,
  RulesConfig,
  SignalEffect,
  SignalId,
  SignalLexicon,
  SignalNeed,
} from "./types";
import { SIGNALS } from "./types";
// targets.ts imports DAILY from here; each side only uses the other inside functions.
import { dailyTargets } from "./targets";

/**
 * Ingredient signals and positive nutrients (rules 2026.11.5).
 *
 * The nutrition panel scores five nutrients. These rules use the rest of what a label says:
 *
 * 1. Ingredient signals: things the panel can't show. Partially hydrogenated oil (trans fat),
 *    phosphate and potassium additives, added fructose, alcohol, caffeine, non-sugar
 *    sweeteners and markers of ultra-processing. What a match does depends on the person:
 *    phosphate additives matter for kidney disease, not for everyone.
 * 2. Ingredient order: ingredients are listed by weight, so "sugar" second means a lot of it.
 * 3. Positive nutrients: fibre, a good carbohydrate-to-fibre ratio, wholegrain as the first
 *    ingredient, and protein (except with kidney disease, where protein is limited).
 * 4. Portion: for single packs, how much of a daily limit one whole pack gives.
 *
 * Signals that duplicate a scored nutrient (added sugar vs. the sugars value) never take points
 * off: they only explain. Bonuses are bounded and never lift a capped score above the cap, and
 * penalties are bounded too, so the nutrient score stays the backbone of the result.
 *
 * Sources (see docs/recommendation-algorithm.md): WHO REPLACE / NAFDAC Fats and Oils
 * Regulations 2022 (trans fat ≤ 2 g/100 g fat); KDOQI 2020 CKD nutrition guideline (phosphate
 * additives); WHO 2025 lower-sodium salt substitute guideline (kidney exclusion); WHO 2023
 * non-sugar sweetener guideline; EASL–EASD–EASO 2024 MASLD guideline (sugary drinks, UPF,
 * alcohol); EU Regulation 1924/2006 nutrition claims (fibre and protein levels); AHA 10:1
 * carbohydrate-to-fibre ratio; NOVA classification (processing markers).
 * Every word list and effect needs dietitian sign-off, like the allergen lexicons.
 */

export const SIGNAL_LEXICONS: Readonly<Record<SignalId, SignalLexicon>> = {
  trans_fat: {
    label: "a source of industrial trans fat",
    terms: [
      "partially hydrogenated", "partially hydrogenated oil", "partially hydrogenated fat", "partially-hydrogenated",
      "trans fat", "trans fats", "trans fatty acids", "vanaspati",
    ],
    possible: ["hydrogenated", "hydrogenated vegetable oil", "hydrogenated vegetable fat", "hydrogenated palm oil", "vegetable shortening", "shortening"],
    exclusions: ["fully hydrogenated", "non-hydrogenated", "non hydrogenated", "unhydrogenated", "0g trans fat", "0 g trans fat", "zero trans fat"],
  },
  phosphate: {
    label: "a phosphate additive",
    terms: [
      "phosphoric acid", "e338", "sodium phosphate", "sodium phosphates", "disodium phosphate", "trisodium phosphate", "e339*",
      "potassium phosphate", "dipotassium phosphate", "e340*", "calcium phosphate", "dicalcium phosphate", "tricalcium phosphate",
      "monocalcium phosphate", "e341*", "e343*", "magnesium phosphate", "diphosphate", "e450*", "triphosphate", "e451*",
      "polyphosphate", "e452*", "pyrophosphate", "sodium acid pyrophosphate", "sodium tripolyphosphate", "sodium hexametaphosphate",
      "sodium aluminium phosphate", "e541", "phosphate", "*phosphate",
    ],
    possible: [],
    // Vitamin forms used to fortify flour, cereals and drinks (a few mg: not a phosphorus
    // load). Audit M2: "riboflavin-5'-phosphate" took 15 points off fortified flour for kidney disease.
    exclusions: [
      "riboflavin 5' phosphate", "riboflavin 5 phosphate", "riboflavin phosphate", "sodium riboflavin phosphate",
      "riboflavin 5' phosphate sodium", "pyridoxal 5' phosphate", "pyridoxal 5 phosphate", "pyridoxal phosphate",
      "pyridoxine phosphate", "thiamine pyrophosphate", "thiamine monophosphate", "thiamin pyrophosphate",
      "ascorbyl phosphate", "sodium ascorbyl phosphate", "magnesium ascorbyl phosphate", "ascorbyl 2 phosphate",
    ],
  },
  potassium_additive: {
    label: "a potassium salt",
    terms: ["potassium chloride", "e508", "potassium lactate", "e326", "low sodium salt", "potassium-enriched salt", "salt substitute"],
    possible: [],
    exclusions: [],
  },
  added_fructose: {
    label: "added fructose",
    terms: [
      "high fructose corn syrup", "glucose-fructose syrup", "fructose-glucose syrup", "fructose syrup", "crystalline fructose",
      "fructose", "invert sugar", "invert syrup", "agave syrup", "agave",
    ],
    possible: [],
    exclusions: [],
  },
  alcohol: {
    label: "alcohol",
    terms: ["alcohol", "ethanol", "ethyl alcohol", "wine", "beer", "rum", "brandy", "whisky", "whiskey", "vodka", "liqueur", "palm wine", "spirits"],
    possible: [],
    exclusions: [
      "sugar alcohol", "sugar alcohols", "alcohol-free", "alcohol free", "non-alcoholic", "non alcoholic", "dealcoholised",
      "wine vinegar", "white wine vinegar", "red wine vinegar", "spirit vinegar",
      // Not drinking alcohol (audit M3): flavouring solvents and flavours named after a drink.
      "benzyl alcohol", "cetyl alcohol", "stearyl alcohol", "cetearyl alcohol", "polyvinyl alcohol",
      "rum flavour", "rum flavor", "rum flavouring", "rum flavoring", "rum essence", "rum aroma", "rum and raisin flavour",
      "wine flavour", "wine flavor", "brandy flavour", "brandy flavor", "brandy essence", "whisky flavour", "whiskey flavor",
      "liqueur flavour", "liqueur flavor", "beer flavour", "beer flavor",
      // Soft drinks called beer, and beer or wine sold without alcohol (re-audit R9).
      "ginger beer", "root beer", "non-alcoholic beer", "non-alcoholic malt beer", "alcohol-free beer", "non-alcoholic wine",
      "alcohol-free wine", "non-alcoholic malt drink",
    ],
  },
  caffeine: {
    label: "caffeine",
    terms: LEXICONS.caffeine.terms,
    possible: [],
    exclusions: LEXICONS.caffeine.exclusions,
  },
  sweetener: {
    label: "a non-sugar sweetener",
    terms: [
      "aspartame", "e951", "acesulfame", "acesulfame k", "acesulfame potassium", "e950", "sucralose", "e955", "saccharin",
      "e954", "cyclamate", "sodium cyclamate", "e952", "steviol glycosides", "stevia", "e960", "neotame", "e961",
      "advantame", "e969", "sweetener", "sweeteners",
    ],
    possible: [],
    exclusions: [],
  },
  added_sugar: {
    label: "added sugar",
    terms: [
      "sugar", "cane sugar", "brown sugar", "icing sugar", "sucrose", "glucose", "glucose syrup", "dextrose", "corn syrup",
      "maltose", "malt syrup", "honey", "molasses", "treacle", "golden syrup", "invert sugar", "fructose", "syrup",
    ],
    possible: ["maltodextrin", "fruit juice concentrate", "malt extract", "date syrup", "concentrated grape juice"],
    exclusions: ["sugar alcohol", "sugar alcohols", "sugar snap", "sugar-free", "sugar free"],
  },
  wholegrain: {
    label: "a wholegrain",
    terms: [
      "wholegrain", "whole grain", "wholewheat", "whole wheat", "wholemeal", "whole meal", "whole oats", "oats", "rolled oats",
      "oat flakes", "brown rice", "millet", "sorghum", "guinea corn", "acha", "fonio", "whole maize", "whole corn",
      "wholegrain*", "wholewheat*", "wholemeal*",
    ],
    possible: [],
    exclusions: ["oat fibre", "oat fiber"],
  },
  ultra_processed: {
    label: "a processing marker",
    terms: [
      "flavour enhancer", "flavor enhancer", "monosodium glutamate", "e621", "disodium inosinate", "disodium guanylate",
      "e627", "e631", "e635", "artificial flavour", "artificial flavor", "flavouring", "flavourings", "flavoring", "flavorings",
      "nature identical", "modified starch", "modified corn starch", "modified maize starch", "e1404", "e1412", "e1414",
      "e1420", "e1422", "e1442", "e1450", "maltodextrin", "hydrolysed vegetable protein", "hydrolyzed vegetable protein",
      "hydrolysed protein", "protein isolate", "emulsifier", "emulsifiers", "e471", "mono- and diglycerides", "e472e", "e481",
      "sodium stearoyl lactylate", "polysorbate", "e433", "carrageenan", "e407", "carboxymethyl cellulose", "e466",
      "glucose syrup", "high fructose corn syrup", "glucose-fructose syrup", "invert sugar", "hydrogenated",
      "tartrazine", "e102", "sunset yellow", "e110", "allura red", "e129", "ponceau", "e124", "e150c", "e150d",
      "artificial colour", "artificial color", "aspartame", "acesulfame", "sucralose", "e950", "e951", "e955",
    ],
    possible: [],
    // The same hydrogenation exclusions as trans fat (audit M4).
    exclusions: ["fully hydrogenated", "non-hydrogenated", "non hydrogenated", "unhydrogenated"],
  },
  // ---- Rules 2026.11.25 (fix plan P3). Word lists need clinician / dietitian sign-off.
  polyol: {
    label: "a sugar alcohol (polyol)",
    terms: ["sorbitol", "e420", "mannitol", "e421", "xylitol", "e967", "maltitol", "e965", "isomalt", "e953", "lactitol", "e966", "erythritol", "e968", "polyol", "polyols", "sugar alcohol", "sugar alcohols"],
    possible: [],
    exclusions: [],
  },
  spicy: {
    label: "a hot spice",
    terms: ["chilli", "chili", "chillies", "chilies", "chilli pepper", "cayenne", "cayenne pepper", "scotch bonnet", "ata rodo", "habanero", "black pepper", "white pepper", "pepper", "hot pepper", "red pepper", "suya spice", "yaji", "paprika", "capsicum extract", "capsaicin", "hot sauce", "pepper soup spice"],
    possible: ["spices", "spice", "spice mix"],
    exclusions: ["sweet pepper", "bell pepper", "green pepper", "red bell pepper", "peppermint", "sweet paprika"],
  },
  carbonated: {
    label: "carbonation",
    terms: ["carbonated water", "carbon dioxide", "e290", "sparkling water", "soda water"],
    possible: [],
    exclusions: [],
  },
  mint: { label: "mint", terms: ["mint", "peppermint", "spearmint", "menthol", "peppermint oil"], possible: [], exclusions: [] },
  citrus: {
    label: "citrus",
    terms: ["orange juice", "lemon juice", "lime juice", "grapefruit", "orange juice concentrate", "lemon juice concentrate", "citrus", "orange", "lemon", "lime", "tangerine"],
    possible: [],
    exclusions: ["orange colour", "orange color", "lemon grass", "lemongrass", "lime water", "orange flavour", "orange flavor", "lemon flavour", "lemon flavor"],
  },
  chocolate: { label: "chocolate or cocoa", terms: ["cocoa", "cocoa powder", "cocoa mass", "chocolate", "cacao", "cocoa solids"], possible: [], exclusions: ["cocoa butter"] },
  fava: {
    label: "fava (broad) beans or another G6PD trigger",
    terms: ["fava", "fava bean", "broad bean", "faba bean", "vicia faba", "field bean", "quinine"],
    possible: ["bean flour", "mixed beans"],
    exclusions: [],
  },
  gelatin: {
    label: "gelatine",
    terms: ["gelatin", "gelatine", "e441", "pork gelatin", "pork gelatine", "beef gelatin", "beef gelatine", "collagen", "isinglass"],
    possible: [],
    exclusions: ["halal gelatin", "halal gelatine", "fish gelatin", "fish gelatine", "plant collagen", "vegan collagen"],
  },
  pork: {
    label: "pork",
    terms: ["pork", "lard", "bacon", "ham", "pork fat", "pork gelatin", "pork gelatine", "porcine", "pig", "swine", "pancetta", "prosciutto", "chorizo", "pepperoni", "salami"],
    possible: ["sausage", "hot dog", "frankfurter", "luncheon meat"],
    exclusions: ["turkey ham", "chicken ham", "beef bacon", "turkey bacon", "chicken sausage", "beef sausage", "halal sausage", "vegetarian sausage", "guinea pig"],
  },
  high_mercury_fish: {
    label: "a fish high in mercury",
    terms: ["shark", "swordfish", "king mackerel", "marlin", "tilefish", "bigeye tuna", "orange roughy"],
    possible: ["tuna"],
    exclusions: ["light tuna", "skipjack tuna"],
  },
  liver: {
    label: "liver (very high in vitamin A)",
    terms: ["liver", "chicken liver", "beef liver", "liver pate", "liver sausage", "cod liver oil", "fish liver oil"],
    possible: [],
    exclusions: ["liver salts", "liver tonic"],
  },
  unpasteurised: {
    label: "unpasteurised milk or cheese",
    terms: ["unpasteurised", "unpasteurized", "raw milk", "wara", "fura da nono", "nono", "brie", "camembert", "blue cheese", "gorgonzola", "roquefort"],
    possible: ["fresh cheese", "soft cheese"],
    exclusions: [],
  },
  honey: { label: "honey", terms: ["honey", "raw honey", "honey powder", "honeycomb"], possible: [], exclusions: ["honeydew", "honeydew melon", "honey flavour", "honey flavor", "honeybush"] },
  yeast_extract: {
    label: "a purine-rich ingredient (yeast or malt)",
    terms: ["yeast extract", "autolysed yeast", "autolyzed yeast", "brewers yeast", "yeast", "marmite", "malted barley", "barley malt", "malt extract", "barley malt extract", "hops"],
    possible: [],
    exclusions: ["malt vinegar"],
  },
  organ_meat: {
    label: "organ meat",
    terms: ["kidney", "liver", "tripe", "shaki", "kpomo", "offal", "gizzard", "sweetbread", "beef extract", "meat extract"],
    possible: [],
    exclusions: ["kidney bean", "kidney beans", "red kidney beans", "liver salts"],
  },
  small_oily_fish: {
    label: "sardines, anchovies or crayfish (high in purines)",
    terms: ["sardine", "anchovy", "anchovies", "herring", "mackerel", "titus", "crayfish", "ede", "dried fish", "stockfish", "okporoko", "fish powder", "shrimp powder", "dried shrimp"],
    possible: [],
    exclusions: [],
  },
  meat: {
    label: "meat",
    terms: [
      "meat", "beef", "pork", "chicken", "turkey", "goat", "goat meat", "lamb", "mutton", "veal", "bacon", "ham", "lard", "tallow", "suet",
      "chicken fat", "beef fat", "chicken extract", "beef extract", "chicken powder", "beef powder", "chicken stock", "beef stock", "meat extract",
      "gelatin", "gelatine", "e441", "bone broth", "sausage", "corned beef", "luncheon meat", "kpomo", "shaki", "gizzard",
      // Flavour names in Malay and Indonesian on imported noodles (Retest 1 P3-15: "Kari Ayam").
      "ayam", "daging", "babi", "sapi", "kambing",
    ],
    possible: ["chicken flavour", "chicken flavor", "beef flavour", "beef flavor", "meat flavour", "meat flavor", "natural flavour", "natural flavouring", "e471", "l-cysteine", "e920"],
    exclusions: ["coconut meat", "vegetarian sausage", "vegan sausage", "plant-based meat", "soy meat", "nut meat", "fish gelatin", "fish gelatine", "plant gelatin"],
  },
  fish_seafood: {
    label: "fish or seafood",
    terms: [
      "fish", "fish oil", "fish sauce", "fish powder", "fish gelatin", "fish gelatine", "anchovy", "anchovies", "sardine", "tuna", "mackerel",
      "titus", "herring", "salmon", "cod", "stockfish", "okporoko", "panla", "bonga", "crayfish", "ede", "shrimp", "prawn", "crab",
      "lobster", "periwinkle", "snail", "igbin", "oyster", "oyster sauce", "mussel", "squid", "isinglass",
    ],
    possible: ["worcestershire sauce", "seafood flavour", "seafood flavor", "omega 3", "omega-3"],
    exclusions: [],
  },
  animal_product: {
    label: "an animal product",
    terms: [
      "milk", "milk powder", "milk solids", "skimmed milk", "whole milk", "cream", "butter", "butter oil", "ghee", "cheese", "yoghurt", "yogurt", "whey",
      "whey powder", "casein", "caseinate", "sodium caseinate", "lactose", "egg", "egg yolk", "egg white", "albumen", "honey", "beeswax", "e901",
      "shellac", "e904", "carmine", "e120", "cochineal", "lanolin", "vitamin d3", "wara", "nono", "condensed milk", "evaporated milk",
    ],
    possible: ["natural flavour", "natural flavouring", "e471", "lecithin", "l-cysteine", "e920", "stearic acid", "e570"],
    exclusions: [
      "coconut milk", "coconut cream", "soy milk", "soya milk", "almond milk", "oat milk", "rice milk", "tiger nut milk", "tigernut milk", "peanut butter",
      "cocoa butter", "shea butter", "nut butter", "milk thistle", "non-dairy creamer", "cream of tartar", "butter flavour", "butter flavor",
      "sunflower lecithin", "soy lecithin", "soya lecithin", "vegan cheese", "vegetable ghee",
    ],
  },
  carmine: { label: "carmine (made from insects)", terms: ["carmine", "e120", "cochineal", "carminic acid", "natural red 4"], possible: [], exclusions: [] },
  palm_kernel: {
    label: "palm kernel or coconut oil (high in saturated fat)",
    terms: ["palm kernel oil", "palm kernel", "palm kernel fat", "coconut oil", "coconut fat", "hydrogenated palm kernel oil"],
    possible: [],
    exclusions: [],
  },
  sodium_additive: {
    label: "a sodium additive",
    terms: [
      "monosodium glutamate", "msg", "e621", "sodium bicarbonate", "bicarbonate of soda", "baking soda", "e500", "sodium benzoate", "e211", "sodium nitrite",
      "e250", "sodium nitrate", "e251", "sodium citrate", "e331", "sodium alginate", "e401", "disodium inosinate", "disodium guanylate", "e627", "e631",
      "e635", "sodium caseinate", "sodium metabisulphite", "e223", "sodium erythorbate", "e316",
    ],
    possible: [],
    exclusions: ["low sodium"],
  },
  animal_rennet: {
    label: "animal rennet",
    terms: ["animal rennet", "calf rennet", "rennet", "pepsin", "chymosin"],
    possible: ["enzymes"],
    exclusions: ["microbial rennet", "vegetable rennet", "vegetarian rennet", "non-animal rennet", "microbial enzymes"],
  },
  acidic: {
    label: "an acidic ingredient",
    terms: ["citric acid", "e330", "phosphoric acid", "e338", "malic acid", "e296", "vinegar", "acetic acid", "e260", "tomato paste", "tomato"],
    possible: [],
    exclusions: [],
  },
  lactose_source: {
    label: "a lactose source",
    terms: ["milk", "milk powder", "milk solids", "skimmed milk powder", "whey", "whey powder", "lactose", "condensed milk", "evaporated milk", "cream", "yoghurt", "yogurt", "wara"],
    possible: [],
    exclusions: ["lactose-free", "coconut milk", "soy milk", "soya milk", "almond milk", "oat milk", "tiger nut milk", "milk thistle", "cocoa butter", "cream of tartar"],
  },
  onion_garlic: { label: "onion or garlic", terms: ["onion", "onion powder", "garlic", "garlic powder", "shallot", "leek"], possible: [], exclusions: ["onion flavour", "garlic flavour"] },
};

/**
 * Nutrition-panel entries pasted into an ingredients field ("Trans fat: 0g", "Sodium 200mg",
 * "Nutrition facts"). They aren't ingredients, so they're removed before ingredient signals are
 * read (audit M1: "Trans fat: 0g" took 20 points off for heart disease). Only a nutrient name
 * followed by an amount in g, mg, mcg, kcal or kJ is removed, never a percentage, so
 * "Salt (2%)" stays an ingredient. A trans fat amount above zero stays: it is evidence.
 */
const PANEL_NUTRIENT =
  "energy|calories|total fat|fat|saturated fat|saturates|trans fat|trans fats|trans fatty acids|cholesterol|sodium|salt|" +
  "total carbohydrates?|carbohydrates?|dietary fib(?:re|er)|fib(?:re|er)|total sugars|added sugars|sugars?|protein";
const PANEL_ENTRY = new RegExp(
  String.raw`(?<![\p{L}])(${PANEL_NUTRIENT})\s*[:=-]?\s*(<\s*)?(\d+(?:[.,]\d+)?)\s*(?:g|mg|mcg|µg|kcal|kj|cal)(?![\p{L}])`,
  "giu",
);
const PANEL_WORDS =
  /(?<![\p{L}])(?:nutrition(?:al)? (?:facts|information|info|declaration)|typical values|amount per serving|servings? per container|serving size|% ?daily value\*?)(?![\p{L}])/giu;

/** "Trans fat 0", "Trans fat: nil", "Trans fat 0%": a declared zero with no unit (re-audit R8). */
const ZERO_TRANS =
  /(?<![\p{L}])trans[ -]?(?:fats?|fatty acids)\s*[:=-]?\s*(?:0(?:[.,]0+)?(?![.,]?\d)\s*(?:g|mg|%)?|nil|none|zero)(?![\p{L}])/giu;

export function stripNutritionPanel(text: string): string {
  return text
    .replace(ZERO_TRANS, " ")
    .replace(PANEL_ENTRY, (m, name: string, lt: string | undefined, value: string) =>
      /^trans/i.test(name) && !lt && Number(value.replace(",", ".")) > 0 ? m : " ",
    )
    .replace(PANEL_WORDS, " ");
}

/**
 * Markers are counted by kind, so "Emulsifier (E471)" counts once. A term not listed here is
 * its own kind (an admin-added term still counts).
 */
const UPF_KIND: Readonly<Record<string, string>> = (() => {
  const groups: Record<string, string[]> = {
    enhancer: ["flavour enhancer", "flavor enhancer", "monosodium glutamate", "e621", "disodium inosinate", "disodium guanylate", "e627", "e631", "e635"],
    flavouring: ["artificial flavour", "artificial flavor", "flavouring", "flavourings", "flavoring", "flavorings", "nature identical"],
    starch: ["modified starch", "modified corn starch", "modified maize starch", "e1404", "e1412", "e1414", "e1420", "e1422", "e1442", "e1450"],
    refined_carb: ["maltodextrin", "glucose syrup", "high fructose corn syrup", "glucose-fructose syrup", "invert sugar"],
    protein: ["hydrolysed vegetable protein", "hydrolyzed vegetable protein", "hydrolysed protein", "protein isolate"],
    emulsifier: ["emulsifier", "emulsifiers", "e471", "mono- and diglycerides", "e472e", "e481", "sodium stearoyl lactylate", "polysorbate", "e433"],
    thickener: ["carrageenan", "e407", "carboxymethyl cellulose", "e466"],
    fat: ["hydrogenated"],
    colour: ["tartrazine", "e102", "sunset yellow", "e110", "allura red", "e129", "ponceau", "e124", "e150c", "e150d", "artificial colour", "artificial color"],
    sweetener: ["aspartame", "acesulfame", "sucralose", "e950", "e951", "e955"],
  };
  const out: Record<string, string> = {};
  for (const [k, ts] of Object.entries(groups)) for (const t of ts) out[t] = k;
  return out;
})();

const TRANS = "Industrial trans fat raises LDL cholesterol and heart disease risk. WHO calls for it to be eliminated, and NAFDAC limits it to 2 g per 100 g of fat.";
const UPF = "Diets high in ultra-processed foods are linked with weight gain, type 2 diabetes and heart disease.";
const FRUCTOSE = "Added fructose and sugary drinks are linked with liver fat; liver and diabetes guidelines advise limiting them.";
const SUGAR_ORDER = "Ingredients are listed by weight, largest first.";
const SWEETENER = "Non-sugar sweeteners don't raise blood sugar, but WHO (2023) advises against relying on them; water is the best swap.";

export const SIGNAL_EFFECTS: Readonly<Record<SignalNeed, Partial<Record<SignalId, SignalEffect>>>> = {
  general: {
    trans_fat: { penalty: 10, why: TRANS },
    ultra_processed: { penalty: 5, why: UPF },
  },
  hypertension: {
    caffeine: { note: true, why: "Caffeine can raise blood pressure for a few hours; large amounts (energy drinks) are best avoided." },
    sodium_additive: { note: true, why: "MSG and other sodium additives add sodium on top of the salt." },
  },
  diabetes: {
    added_fructose: { penalty: 5, why: FRUCTOSE },
    added_sugar: { note: true, why: SUGAR_ORDER },
    sweetener: { note: true, why: SWEETENER },
    polyol: { note: true, why: "Sugar alcohols raise blood sugar less than sugar, but some do a little, and large amounts upset the stomach." },
  },
  weight: {
    ultra_processed: { penalty: 8, why: UPF },
    added_fructose: { penalty: 5, why: FRUCTOSE },
    sweetener: { note: true, why: "WHO (2023) advises against relying on non-sugar sweeteners for weight control." },
    added_sugar: { note: true, why: SUGAR_ORDER },
  },
  cholesterol: {
    trans_fat: { penalty: 20, why: TRANS },
    palm_kernel: { penalty: 5, why: "Palm kernel and coconut oil are very high in saturated fat, which raises LDL cholesterol." },
  },
  heart: {
    trans_fat: { penalty: 20, why: TRANS },
    sodium_additive: { note: true, why: "MSG and other sodium additives add sodium on top of the salt." },
    // Retest 3 S1: a note didn't lower the score, so Pepsi was "Good match 86%" with heart disease.
    caffeine: { penalty: 5, why: "Caffeine can raise heart rate and blood pressure; ask your doctor how much is safe for you." },
  },
  kidney: {
    phosphate: {
      penalty: 15,
      why: "Phosphate additives are absorbed far more than the phosphorus in fresh food, and kidney diets usually limit them (KDOQI 2020). Phosphorus isn't on most labels, so the ingredients are the only clue.",
    },
    potassium_additive: {
      caution: true,
      why: "Potassium salts can raise blood potassium when the kidneys can't remove it. WHO's 2025 salt-substitute guideline excludes people with kidney disease.",
    },
  },
  fatty_liver: {
    added_fructose: { penalty: 10, why: FRUCTOSE },
    alcohol: { caution: true, why: "Liver guidelines (EASL 2024) advise avoiding alcohol with fatty liver." },
    ultra_processed: { penalty: 8, why: UPF },
    added_sugar: { note: true, why: SUGAR_ORDER },
  },
  // ---- Rules 2026.11.25 (fix plan P2-19…P2-24, P3). Effects need clinician sign-off.
  prediabetes: {
    added_fructose: { penalty: 5, why: FRUCTOSE },
    added_sugar: { note: true, why: SUGAR_ORDER },
    sweetener: { note: true, why: SWEETENER },
  },
  diabetes_t1: {
    added_sugar: { note: true, why: `${SUGAR_ORDER} Count the carbohydrate per serving for your insulin dose.` },
    sweetener: { note: true, why: SWEETENER },
  },
  pregnancy: {
    alcohol: { block: true, why: "No amount of alcohol is known to be safe in pregnancy (WHO)." },
    caffeine: { caution: true, why: "In pregnancy, keep caffeine under 200 mg a day (WHO, NHS): about two cups of instant coffee." },
    high_mercury_fish: { caution: true, why: "Shark, swordfish, marlin and king mackerel are high in mercury, which can harm a baby's nervous system." },
    liver: { caution: true, why: "Liver and liver products are very high in vitamin A (retinol), which can harm a baby in pregnancy." },
    unpasteurised: { caution: true, why: "Unpasteurised milk and soft cheeses can carry listeria, which is dangerous in pregnancy." },
    sweetener: { note: true, why: "Sweeteners within normal amounts are considered safe in pregnancy; avoid saccharin if your doctor advises." },
  },
  breastfeeding: {
    alcohol: { caution: true, why: "Alcohol passes into breast milk; avoid it, or wait at least 2 hours per drink before feeding." },
    caffeine: { note: true, why: "Caffeine passes into breast milk: keep to under 200–300 mg a day." },
  },
  infant: {
    honey: { caution: true, why: "Never give honey to a baby under 1 year: it can carry botulism spores." },
    alcohol: { block: true, why: "Alcohol is never safe for babies and young children." },
    caffeine: { caution: true, why: "Caffeine isn't recommended for children under 3." },
    sweetener: { caution: true, why: "Sweeteners aren't recommended for babies and young children." },
    added_sugar: { note: true, why: "Babies and toddlers under 2 shouldn't have added sugar (WHO)." },
  },
  sickle_cell: {
    alcohol: { caution: true, why: "Alcohol dehydrates, and dehydration can trigger a sickle cell crisis." },
    caffeine: { penalty: 5, why: "Caffeinated drinks can add to dehydration; water is the best drink with sickle cell disease." },
  },
  g6pd: {
    fava: { caution: true, why: "Fava (broad) beans, and quinine in tonic water, can trigger haemolysis with G6PD deficiency. Your doctor's list of triggers comes first." },
  },
  ulcer: {
    caffeine: { penalty: 5, why: "Caffeine increases stomach acid and can worsen ulcer pain." },
    alcohol: { caution: true, why: "Alcohol irritates the stomach lining and slows ulcer healing." },
    spicy: { penalty: 5, why: "Hot pepper and chilli can worsen ulcer pain for many people." },
    acidic: { note: true, why: "Acidic foods and drinks can make ulcer pain worse for some people." },
  },
  gerd: {
    caffeine: { penalty: 5, why: "Caffeine can relax the valve at the top of the stomach and trigger reflux." },
    carbonated: { penalty: 5, why: "Fizzy drinks can trigger reflux and bloating." },
    chocolate: { penalty: 5, why: "Chocolate is a common reflux trigger." },
    mint: { penalty: 5, why: "Mint relaxes the valve at the top of the stomach and can trigger reflux." },
    spicy: { penalty: 5, why: "Spicy food is a common reflux trigger." },
    citrus: { penalty: 5, why: "Citrus and acidic drinks can trigger heartburn." },
    alcohol: { caution: true, why: "Alcohol is a strong reflux trigger." },
  },
  gout: {
    added_fructose: { penalty: 10, why: "Fructose raises uric acid; sugary drinks are linked with gout attacks." },
    alcohol: { caution: true, why: "Alcohol, especially beer, raises uric acid and triggers gout attacks." },
    yeast_extract: { penalty: 10, why: "Yeast and malt are rich in purines, which the body turns into uric acid. Beer and malt drinks are common gout triggers." },
    small_oily_fish: { penalty: 10, why: "Sardines, anchovies, herring and crayfish are high in purines." },
    organ_meat: { caution: true, why: "Organ meats (liver, kidney, tripe) are very high in purines." },
  },
  ibs: {
    polyol: { caution: true, why: "Sugar alcohols such as sorbitol are high-FODMAP and commonly trigger IBS symptoms." },
    added_fructose: { penalty: 10, why: "Excess fructose is high-FODMAP and a common IBS trigger." },
    lactose_source: { note: true, why: "Lactose is high-FODMAP; many people with IBS tolerate small amounts." },
    onion_garlic: { note: true, why: "Onion and garlic are high-FODMAP and common IBS triggers." },
  },
  anaemia: {
    caffeine: { note: true, why: "Tea and coffee reduce iron absorption: drink them between meals, not with them." },
  },
  elderly: {
    sodium_additive: { note: true, why: "Sodium additives add to the salt you eat in a day." },
  },
  halal: {
    pork: { block: true, why: "Pork and pork products aren't halal." },
    gelatin: { block: true, why: "Gelatine is usually from pork or non-halal beef unless the pack says halal." },
    alcohol: { block: true, why: "Alcohol isn't halal." },
    carmine: { block: true, why: "Carmine (E120) is made from insects; most scholars consider it not halal." },
    animal_rennet: { caution: true, why: "Animal rennet is halal only from a halal-slaughtered animal: check the pack for a halal mark." },
  },
  vegetarian: {
    meat: { block: true, why: "Not vegetarian: contains meat or an ingredient made from it." },
    fish_seafood: { block: true, why: "Not vegetarian: contains fish or seafood (crayfish included)." },
    gelatin: { block: true, why: "Gelatine is made from animal bones and skin." },
    animal_rennet: { block: true, why: "Animal rennet comes from a calf's stomach." },
    carmine: { block: true, why: "Carmine (E120) is made from insects." },
  },
  vegan: {
    meat: { block: true, why: "Not vegan: contains meat or an ingredient made from it." },
    fish_seafood: { block: true, why: "Not vegan: contains fish or seafood." },
    gelatin: { block: true, why: "Gelatine is made from animal bones and skin." },
    animal_rennet: { block: true, why: "Animal rennet comes from a calf's stomach." },
    carmine: { block: true, why: "Carmine (E120) is made from insects." },
    animal_product: { block: true, why: "Not vegan: contains milk, egg, honey or another animal product." },
  },
  low_carb: {
    added_sugar: { note: true, why: SUGAR_ORDER },
  },
};

export const POSITIVE_RULES: Readonly<PositiveRules> = {
  fibre: { food: [3, 6], drink: [1.5, 3] },
  fibreBonus: [3, 6],
  carbFibreRatio: 10,
  wholegrainBonus: 3,
  proteinShare: [12, 20],
  proteinBonus: [1, 3],
  maxBonus: 10,
  maxPenalty: 30,
  ultraProcessedMin: 3,
  // Single-serve packs only (audit M10): a 70 g noodle pack or a 500 ml bottle is eaten at once,
  // a 500 g bag of flour or rice isn't.
  packNoteMaxSize: { food: 250, drink: 600 },
};

/** WHO daily limits for adults: salt < 5 g, free sugars < 10% of energy (≈ 50 g), on 2,000 kcal. */
export const DAILY = { salt_g: 5, sugars_g: 50, energy_kcal: 2000 } as const;
const PACK_NOTE_SHARE = 0.25;

const has = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);
const ordinal = (n: number) => (n === 1 ? "first" : n === 2 ? "second" : n === 3 ? "third" : `number ${n}`);
const r1 = (v: number) => Math.round(v * 10) / 10;

export interface SignalResult {
  /** Points to subtract (bounded by maxPenalty). */
  penalty: number;
  /** Points to add (bounded by maxBonus). */
  bonus: number;
  caution: boolean;
  /** A diet or life-stage rule rules the product out (Not suitable). */
  block: boolean;
  /** Evidence about concerns in the ingredients ("ingredient"). */
  concerns: Evidence[];
  /** Information lines and positives, shown after the concerns. */
  notes: Evidence[];
  /** Signals that raised a concern (penalty or caution), for alternatives' reasons. */
  flags: SignalId[];
  /** Signals found that only add a note (no penalty, caution or block). */
  noted: SignalId[];
  hits: string[];
}

export function effectFor(id: SignalId, needs: readonly SignalNeed[], table: RulesConfig["signalEffects"]): SignalEffect | null {
  let best: SignalEffect | null = null;
  for (const n of needs) {
    const e = table?.[n]?.[id];
    if (!e) continue;
    if (!best) best = e;
    else
      best = {
        penalty: Math.max(best.penalty ?? 0, e.penalty ?? 0) || undefined,
        caution: best.caution || e.caution || undefined,
        block: best.block || e.block || undefined,
        note: best.note || e.note || undefined,
        // The reason that comes with the strongest effect.
        why:
          (e.block && !best.block) || (!best.block && ((e.penalty ?? 0) > (best.penalty ?? 0) || (e.caution && !best.caution))) ? e.why : best.why,
      };
  }
  return best;
}

/** The position (1-based) of the first top-level ingredient matching the terms, or 0. */
function position(p: Product, terms: readonly string[], exclusions: readonly string[]): { at: number; found: string } {
  for (let i = 0; i < p.ingredients.length; i++) {
    const found = findTerms(stripNutritionPanel(matchText([stripNutritionPanel(p.ingredients[i] ?? "")])), terms, exclusions);
    if (found.length) return { at: i + 1, found: found[0] ?? "" };
  }
  return { at: 0, found: "" };
}

export function evaluateSignals(p: Product, needs: HealthNeeds, rules: RulesConfig): SignalResult {
  const lex = rules.signals ?? SIGNAL_LEXICONS;
  const table = rules.signalEffects ?? SIGNAL_EFFECTS;
  const pos = rules.positives ?? POSITIVE_RULES;
  const conditions = needs.conditions as readonly ConditionId[];
  const scope: SignalNeed[] = ["general", ...conditions];
  const out: SignalResult = { penalty: 0, bonus: 0, caution: false, block: false, concerns: [], notes: [], flags: [], noted: [], hits: [] };
  // Stripped before parsing too: the parser drops percentages, which would turn "Trans fat 0%"
  // into a bare "Trans fat".
  const text = stripNutritionPanel(matchText(p.ingredients.map(stripNutritionPanel)));
  const hasList = p.ingredients.length > 0;
  // A hydrogenated fat is counted once: as trans fat when that signal fires, not again as a
  // processing marker (audit M4).
  let transFired = false;

  if (hasList) {
    for (const id of SIGNALS) {
      if (id === "added_sugar" || id === "wholegrain") continue; // handled below (order-based)
      const e = effectFor(id, scope, table);
      if (!e) continue;
      const l = lex[id];
      if (!l) continue;
      let found = findTerms(text, l.terms, l.exclusions);
      if (id === "ultra_processed") {
        if (transFired) found = found.filter((t) => UPF_KIND[t] !== "fat");
        const kinds = new Set(found.map((t) => UPF_KIND[t] ?? t));
        if (kinds.size < pos.ultraProcessedMin) continue;
        // One example per kind, so the line names different things.
        const seen = new Set<string>();
        found = found.filter((t) => {
          const k = UPF_KIND[t] ?? t;
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        });
        apply(out, id, e, `Highly processed: contains ${found.slice(0, 3).join(", ")}${found.length > 3 ? " and more" : ""}. ${e.why}`, found);
        continue;
      }
      if (found.length) {
        apply(out, id, e, `Contains ${found[0]} (${l.label}). ${e.why}`, found);
        if (id === "trans_fat") transFired = true;
        continue;
      }
      const maybe = l.possible.length ? findTerms(text, l.possible, [...l.exclusions, ...l.terms]) : [];
      if (maybe.length && (e.penalty || e.caution || e.block)) {
        // Half the penalty and no Caution: it only sometimes is the thing. For a diet rule a
        // possible source ("natural flavouring", E471) is Caution: check the pack.
        const half: SignalEffect = e.block
          ? { caution: true, why: e.why }
          : { penalty: e.penalty ? Math.round(e.penalty / 2) : undefined, note: e.caution, why: e.why };
        apply(out, id, half, `Contains ${maybe[0]}, which may be ${l.label}. Check the pack. ${e.why}`, maybe);
        if (id === "trans_fat") transFired = true;
      }
    }

    // Added sugar: the panel already scores the amount, so this only explains, using order.
    const sugarEffect = effectFor("added_sugar", scope, table);
    const sl = lex.added_sugar;
    if (sugarEffect?.note && sl) {
      const { at, found } = position(p, sl.terms, sl.exclusions);
      if (at > 0 && at <= 3) {
        const extra = has(p.nutr.sugars_g) ? "" : " There's no sugar value on record, so check the label.";
        out.notes.push({ code: "note", text: `${cap(found)} is the ${ordinal(at)} ingredient. ${sugarEffect.why}${extra}` });
      } else if (at === 0 && has(p.nutr.sugars_g) && p.nutr.sugars_g > rules.thresholds[p.kind].sugars_g[0]) {
        const maybe = findTerms(text, sl.possible, sl.exclusions);
        if (!maybe.length)
          out.notes.push({
            code: "note",
            text: "No added sugar is listed, so some of the sugar may be naturally present (for example from milk or fruit).",
          });
      }
    }
  }

  // ---- positives
  let fibrePts = 0;
  const unit = p.kind === "drink" ? "ml" : "g";
  const [fLo, fHi] = pos.fibre[p.kind];
  if (has(p.fibre_g)) {
    if (p.fibre_g >= fHi) {
      fibrePts = pos.fibreBonus[1];
      out.notes.push({ code: "positive", text: `High in fibre: ${r1(p.fibre_g)} g per 100 ${unit}.` });
    } else if (p.fibre_g >= fLo) {
      fibrePts = pos.fibreBonus[0];
      out.notes.push({ code: "positive", text: `A source of fibre: ${r1(p.fibre_g)} g per 100 ${unit}.` });
    }
    if (has(p.carbs_g) && p.carbs_g >= 10 && p.fibre_g > 0 && p.carbs_g / p.fibre_g <= pos.carbFibreRatio) {
      if (fibrePts < pos.wholegrainBonus) {
        fibrePts = pos.wholegrainBonus;
        out.notes.push({ code: "positive", text: `Good carbohydrate quality: at least 1 g of fibre for every ${pos.carbFibreRatio} g of carbohydrate.` });
      }
    }
  } else if (hasList && lex.wholegrain) {
    const { at, found } = position(p, lex.wholegrain.terms, lex.wholegrain.exclusions);
    if (at === 1) {
      fibrePts = pos.wholegrainBonus;
      out.notes.push({ code: "positive", text: `The first ingredient is a wholegrain (${found}).` });
    }
  }

  let proteinPts = 0;
  if (has(p.protein_g) && has(p.nutr.energy_kcal) && p.nutr.energy_kcal > 0) {
    const share = Math.round(((p.protein_g * 4) / p.nutr.energy_kcal) * 100);
    const [pLo, pHi] = pos.proteinShare;
    if (conditions.includes("kidney")) {
      if (share >= pHi)
        out.notes.push({
          code: "note",
          text: `High in protein (${share}% of calories). Kidney diets often limit protein; how much depends on your stage, so follow your care team.`,
        });
    } else if (share >= pHi) {
      proteinPts = pos.proteinBonus[1];
      out.notes.push({ code: "positive", text: `High in protein: ${share}% of its calories come from protein.` });
    } else if (share >= pLo) {
      proteinPts = pos.proteinBonus[0];
      out.notes.push({ code: "positive", text: `A source of protein: ${share}% of its calories come from protein.` });
    }
  }
  out.bonus = Math.min(pos.maxBonus, fibrePts + proteinPts);
  out.penalty = Math.min(pos.maxPenalty, out.penalty);

  // ---- portion: a whole single pack against the daily limit
  const maxPack = typeof pos.packNoteMaxSize === "number" ? pos.packNoteMaxSize : pos.packNoteMaxSize[p.kind];
  if (p.packSize > 0 && p.packSize <= maxPack) {
    const f = p.packSize / 100;
    const pack = `A whole pack (${p.packSize} ${unit})`;
    // Measured against this person's own limit where the profile changed it (3.75 g of salt with
    // high blood pressure), so the note agrees with "For you, today" and the food log. It said
    // "57% of the 5 g daily limit" beside a card working from 3.75 g (AI test, 2026-12-24).
    const own = dailyTargets(needs);
    const limit = (n: "salt_g" | "sugars_g" | "energy_kcal") => {
      const t = own.applies ? own.list.find((x) => x.nutrient === n && x.personal && x.amount > 0) : undefined;
      return t ? { amount: t.amount, personal: true } : { amount: DAILY[n], personal: false };
    };
    const salt = p.nutr.salt_g;
    const saltLimit = limit("salt_g");
    if (has(salt) && conditions.some((c) => c === "hypertension" || c === "heart" || c === "kidney") && salt * f >= saltLimit.amount * PACK_NOTE_SHARE)
      out.notes.push({
        code: "note",
        text: `${pack} has about ${r1(salt * f)} g of salt: ${Math.round(((salt * f) / saltLimit.amount) * 100)}% of ${saltLimit.personal ? `your ${saltLimit.amount} g` : "the 5 g"} daily limit.`,
      });
    const sugar = p.nutr.sugars_g;
    const sugarLimit = limit("sugars_g");
    if (has(sugar) && conditions.some((c) => c === "diabetes" || c === "weight" || c === "fatty_liver") && sugar * f >= sugarLimit.amount * PACK_NOTE_SHARE)
      // The label gives total sugars; WHO's 50 g limit is for free sugars, so say which it is.
      out.notes.push({
        code: "note",
        text: `${pack} has about ${r1(sugar * f)} g of sugars: ${Math.round(((sugar * f) / sugarLimit.amount) * 100)}% of ${sugarLimit.personal ? `your ${sugarLimit.amount} g` : "the 50 g"} daily limit for free sugars. The label counts all sugars, including any from milk or fruit.`,
      });
    const kcal = p.nutr.energy_kcal;
    const kcalLimit = limit("energy_kcal");
    if (has(kcal) && conditions.includes("weight") && kcal * f >= kcalLimit.amount * PACK_NOTE_SHARE)
      out.notes.push({
        code: "note",
        text: `${pack} has about ${Math.round(kcal * f)} kcal: ${Math.round(((kcal * f) / kcalLimit.amount) * 100)}% of ${kcalLimit.personal ? `your ${kcalLimit.amount.toLocaleString("en-NG")} kcal` : "a 2,000 kcal"} day.`,
      });
    if (has(p.carbs_g) && conditions.includes("diabetes"))
      out.notes.push({
        code: "note",
        text: `${pack} has about ${Math.round(p.carbs_g * f)} g of carbohydrate${has(sugar) ? `, ${Math.round(sugar * f)} g of it sugars` : ""}.`,
      });
  }

  out.hits = [...new Set(out.hits)];
  return out;
}

function apply(out: SignalResult, id: SignalId, e: SignalEffect, text: string, found: string[]) {
  if (e.penalty || e.caution || e.block) {
    out.penalty += e.penalty ?? 0;
    if (e.caution) out.caution = true;
    if (e.block) out.block = true;
    out.concerns.push({ code: "ingredient", text });
    out.flags.push(id);
    out.hits.push(...found);
  } else if (e.note) {
    out.notes.push({ code: "note", text });
    // Retest 3 S4: the name check skips a signal the ingredients already noted ("Contains
    // caffeine" and "Likely contains cola (caffeine)" both showed on Pepsi).
    out.noted.push(id);
  }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Short "No …" reasons for alternatives, by signal. */
export const SIGNAL_REASON: Readonly<Record<SignalId, string>> = {
  trans_fat: "No partially hydrogenated oil",
  phosphate: "No phosphate additives",
  potassium_additive: "No potassium salt",
  added_fructose: "No added fructose",
  alcohol: "No alcohol",
  caffeine: "No caffeine",
  sweetener: "No non-sugar sweeteners",
  added_sugar: "No added sugar",
  wholegrain: "Wholegrain",
  ultra_processed: "Less processed",
  polyol: "No sugar alcohols",
  spicy: "No hot spices",
  carbonated: "Not fizzy",
  mint: "No mint",
  citrus: "No citrus",
  chocolate: "No chocolate",
  fava: "No fava beans",
  gelatin: "No gelatine",
  pork: "No pork",
  high_mercury_fish: "No high-mercury fish",
  liver: "No liver",
  unpasteurised: "No unpasteurised dairy",
  honey: "No honey",
  yeast_extract: "No yeast or malt",
  organ_meat: "No organ meat",
  small_oily_fish: "No sardines or crayfish",
  meat: "No meat",
  fish_seafood: "No fish or seafood",
  animal_product: "No animal products",
  carmine: "No carmine",
  palm_kernel: "No palm kernel or coconut oil",
  sodium_additive: "No sodium additives",
  animal_rennet: "No animal rennet",
  acidic: "Less acidic",
  lactose_source: "No lactose",
  onion_garlic: "No onion or garlic",
};
