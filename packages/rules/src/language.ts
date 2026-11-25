import { normalize } from "./lexicon";
import { LEXICONS } from "./lexicons";

/**
 * Ingredient-list language check (audit C1, rules 2026.11.6; widened in 2026.11.8).
 *
 * Every word list is in English (plus Nigerian local names). A list in another language
 * ("Farine de blé, lait écrémé…") matches nothing, so without this check it would be reported
 * as "No conflicts found" to someone with a milk allergy. Open Food Facts often holds only the
 * original-language list, and Nigeria sells many imports labelled in French, Arabic, Chinese,
 * Dutch, Turkish and Indonesian.
 *
 * Three checks, in order (re-audit R1, 2026-11-23):
 * 1. Script. A list written mostly in a non-Latin script (Arabic, Chinese, Cyrillic…) can't be
 *    read at all.
 * 2. Known languages. Common ingredient words are counted per language (accents stripped, whole
 *    words). A list is foreign when it has at least FOREIGN_MIN distinct words from one language
 *    and more of them than English ingredient words, so bilingual labels ("Wheat flour / farine
 *    de blé") still count as English and are checked as usual. One foreign word is enough when
 *    the list has no English word at all ("Lait", "Arachides").
 * 3. Unrecognised. A list of several words where almost none is a word we know (English,
 *    international, or in a lexicon) is in a language we have no list for.
 *
 * Words shared with English ingredient lists (cacao, aroma, soja, vegetal…) are left out of the
 * foreign lists on purpose. A false "couldn't be checked" is the safe direction: the person is
 * told to read the pack.
 */

const FOREIGN: Readonly<Record<string, readonly string[]>> = {
  French: [
    "eau", "sucre", "sucres", "farine", "lait", "huile", "huiles", "sel", "ble", "beurre", "oeuf", "oeufs", "sirop",
    "arome", "aromes", "conservateur", "conservateurs", "emulsifiant", "emulsifiants", "colorant", "colorants", "acidifiant",
    "poudre", "ecreme", "ecremee", "vegetale", "vegetales", "gaz", "carbonique", "saccharose", "levure", "amidon",
    "epaississant", "correcteur", "acidite", "noisette", "noisettes", "arachide", "arachides", "cacahuete", "cacahuetes",
    "graisse", "graisses", "matiere", "grasse", "entier", "entiere", "concentre", "jus", "lactoserum", "coque", "avoine",
    "orge", "seigle", "moutarde", "poisson", "poissons", "noix", "cajou", "amande", "amandes", "pistache", "pistaches",
    "fromage", "creme", "celeri", "crustaces", "mollusques", "mais", "riz", "tournesol", "colza", "palme", "oignon",
    "oignons", "ail", "epices", "viande", "poulet", "boeuf", "porc", "antioxydant", "stabilisant", "gelifiant", "vinaigre",
    "miel", "froment", "naturels", "artificiel", "artificiels", "tomates", "soja", "grille", "grillees", "grilles", "sesame",
  ],
  Spanish: [
    "agua", "azucar", "azucares", "harina", "leche", "aceite", "trigo", "huevo", "huevos", "jarabe", "conservante",
    "conservantes", "colorante", "colorantes", "emulsionante", "edulcorante", "almidon", "levadura", "suero", "cebada",
    "mostaza", "pescado", "cacahuete", "cacahuetes", "mani", "sal", "almendra", "almendras", "nuez", "nueces", "avellana",
    "avellanas", "mantequilla", "queso", "nata", "maiz", "arroz", "girasol", "antioxidante", "estabilizante", "espesante",
    "acidulante", "vinagre", "cebolla", "ajo", "pollo", "polvo", "desnatada", "entera", "grasa", "grasas", "sesamo", "apio",
    "altramuces", "moluscos", "crustaceos", "sulfitos", "frutos", "cascara", "carbonatada",
  ],
  Portuguese: [
    "acucar", "acucares", "farinha", "leite", "oleo", "ovos", "ovo", "xarope", "corante", "corantes", "emulsificante",
    "amido", "fermento", "soro", "cevada", "mostarda", "peixe", "amendoim", "amendoins", "agua", "sal", "trigo", "manteiga",
    "queijo", "milho", "arroz", "girassol", "aromatizante", "conservante", "espessante", "vinagre", "mel", "cebola", "alho",
    "frango", "desnatado", "gordura", "gorduras", "nozes", "amendoa", "amendoas", "avela", "avelas", "castanha", "caju",
    "po",
  ],
  Italian: [
    "acqua", "zucchero", "zuccheri", "latte", "olio", "frumento", "uova", "uovo", "sciroppo", "amido", "lievito", "orzo",
    "senape", "arachidi", "sale", "farina", "burro", "formaggio", "panna", "riso", "girasole", "aromi", "addensante", "aceto",
    "miele", "cipolla", "aglio", "polvere", "scremato", "grassi", "soia", "nocciole", "mandorle", "noci", "sesamo", "sedano",
    "pesce", "grano", "glutine", "emulsionante",
  ],
  German: [
    "wasser", "zucker", "mehl", "milch", "weizen", "salz", "eier", "pflanzenol", "sahne", "zitronensaure", "starke", "hefe",
    "gerste", "senf", "erdnusse", "erdnuss", "haselnusse", "vollmilch", "magermilch", "milchpulver", "magermilchpulver",
    "vollmilchpulver", "weizenmehl", "kase", "mandeln", "nusse", "walnusse", "cashewkerne", "sellerie", "fisch",
    "glukosesirup", "kakao", "kakaobutter", "kakaomasse", "palmol", "sonnenblumenol", "rapsol", "emulgator", "aromen",
    "konservierungsstoff", "farbstoff", "saureregulator", "verdickungsmittel", "backtriebmittel", "essig", "honig",
    "zwiebeln", "knoblauch", "gewurze", "speisesalz", "jodsalz", "molkenpulver", "laktose", "hafer", "roggen", "dinkel",
    "reis", "trinkwasser", "kohlensaure", "milchzucker", "spuren", "enthalt",
  ],
  Dutch: [
    "melk", "volle", "magere", "melkpoeder", "suiker", "tarwebloem", "tarwe", "bloem", "eieren", "zout", "boter", "kaas",
    "olie", "plantaardige", "plantaardig", "palmolie", "zonnebloemolie", "cacaoboter", "cacaomassa", "conserveermiddel",
    "kleurstof", "zuurteregelaar", "verdikkingsmiddel", "zetmeel", "pinda", "noten", "hazelnoten", "amandelen", "selderij",
    "mosterd", "gerst", "haver", "rogge", "rijst", "azijn", "honing", "knoflook", "kruiden", "specerijen", "weipoeder",
    "glucosestroop", "volkoren", "bevat", "sporen", "emulgator", "speltbloem", "roggebloem", "biologische", "melkeiwit",
  ],
  Turkish: [
    "bugday", "unu", "seker", "sut", "tozu", "yumurta", "tuz", "yag", "yagi", "yagı", "bitkisel", "tereyagi", "tereyagı",
    "peynir", "findik", "fındık", "fistik", "fıstık", "badem", "ceviz", "susam", "nisasta", "misir", "mısır", "pirinc",
    "kakao", "koruyucu", "renklendirici", "duzenleyici", "glikoz", "surubu", "sirke", "sogan", "sarimsak", "sarımsak",
    "baharat", "icerir", "icindekiler", "yulaf", "arpa", "cavdar", "balik", "balık", "hardal", "kereviz", "emulgator",
  ],
  Indonesian: [
    "tepung", "terigu", "gandum", "minyak", "sawit", "garam", "gula", "susu", "bubuk", "telur", "kacang", "tanah", "kedelai",
    "wijen", "ikan", "udang", "penguat", "rasa", "pengemulsi", "pewarna", "pengawet", "perisa", "pati", "ragi", "bawang",
    "cabai", "rempah", "kecap", "mentega", "keju", "jagung", "beras", "nabati", "pengatur", "keasaman", "pengental",
    "pemanis", "mengandung", "bumbu", "sayuran", "ayam", "sapi", "kelapa", "komposisi",
  ],
};

/**
 * Foreign words that are also English words or common in English lists ("au jus", "sal" as a
 * brand, "mani"): they count towards a language, but one of them alone never decides it.
 */
const AMBIGUOUS: ReadonlySet<string> = new Set([
  "jus", "gaz", "sal", "mani", "po", "mel", "soro", "nata", "mais", "sale", "noci", "grano", "olie", "pinda", "rasa", "pati",
  "tanah", "sapi", "arpa", "unu", "yag", "tuz", "sut", "soja", "soia", "sesame", "kakao", "emulgator", "ail", "sel", "riz",
  "ble", "ovo", "reis", "essig", "volle", "bloem", "creme", "palme", "tomates", "porc", "coque", "entier", "grille", "polvo",
  "entera", "grasa", "apio", "frutos", "panna", "grassi", "aromi", "sesamo", "starke", "senf", "spuren", "boter", "noten",
  "sporen", "bevat", "badem", "ragi", "ikan", "ayam", "keju", "gula", "susu",
]);

/** Common English ingredient words: the counterweight for bilingual labels. Distinctively English. */
const ENGLISH: ReadonlySet<string> = new Set([
  "water", "sugar", "sugars", "flour", "milk", "oil", "oils", "salt", "wheat", "egg", "eggs", "syrup", "flavour", "flavor",
  "flavours", "flavors", "flavouring", "flavoring", "flavourings", "flavorings", "preservative", "preservatives", "emulsifier",
  "emulsifiers", "colour", "color", "colours", "colors", "powder", "skimmed", "vegetable", "starch", "yeast", "acid",
  "concentrate", "juice", "whey", "nuts", "nut", "fat", "fats", "cream", "corn", "maize", "rice", "barley", "oats", "mustard",
  "fish", "peanut", "peanuts", "groundnut", "groundnuts", "sweetener", "sweeteners", "thickener", "thickeners", "regulator",
  "regulators", "dioxide", "carbonated", "and", "with", "from", "of", "contains", "the", "may", "contain", "whole", "dried",
  "roasted", "fried", "ground", "refined", "iodised", "iodized", "raising", "agent", "agents", "enhancer", "enhancers",
  "stabiliser", "stabilizer", "stabilisers", "stabilizers", "antioxidant", "antioxidants", "acidity", "seasoning", "spices",
  "spice", "onion", "garlic", "pepper", "chilli", "tomato", "paste", "beef", "chicken", "meat", "seed", "seeds", "beans",
  "bean", "cocoa", "butter", "cheese", "honey", "vinegar", "ginger", "tea", "coffee", "fruit", "soy", "soya", "soybean",
  "sunflower", "coconut", "kernel", "cassava", "yam", "plantain", "potato", "sorghum", "millet", "malted", "extract",
  "hydrogenated", "modified", "fortified", "enriched", "added", "purified", "treated", "drinking", "baking", "soda", "cane",
  "brown", "white", "almonds", "cashew", "cashews", "wholegrain", "wholewheat", "bread", "noodles", "permitted", "nature",
  "identical", "artificial", "skim", "full", "dry", "fresh", "cooked", "leaf", "leaves", "herbs", "sweetened", "condensed",
  "evaporated", "chocolate", "shortening", "gum", "bicarbonate", "iron", "improver", "tartrazine", "sunset", "yellow",
  // Fruit, vegetables, herbs and spices: lists made only of these are still English.
  "pineapple", "orange", "apple", "mango", "lemon", "lime", "banana", "carrot", "dates", "date", "cloves", "clove",
  "cinnamon", "nutmeg", "turmeric", "thyme", "curry", "crayfish", "locust", "melon", "okra", "tiger", "groundnuts", "peas",
  "lentils", "cabbage", "spinach", "pumpkin", "cucumber", "grape", "grapes", "strawberry", "berries", "cherry", "guava",
  "pawpaw", "papaya", "watermelon", "raisins", "oat", "bran", "germ", "sweet", "bitter", "black", "red", "green", "hot",
  "smoked", "salted", "pure", "raw", "organic", "extra", "virgin", "leaf", "root", "bark", "peel", "pulp", "husk",
  "shrimp", "prawn", "stockfish", "pork", "goat", "turkey", "lamb", "mutton", "liver", "bone", "broth", "stock", "cube",
  "beer", "wine", "alcohol", "alcoholic", "non", "free", "low", "high", "reduced", "light", "mixed", "blend", "base",
]);

/**
 * International and technical words that say nothing about the language (the same in English,
 * French, German…): they keep a list from looking "unrecognised", but aren't English evidence.
 */
const NEUTRAL: ReadonlySet<string> = new Set([
  "glucose", "dextrose", "fructose", "lactose", "maltose", "sucrose", "maltodextrin", "gluten", "lecithin", "lecithine",
  "caramel", "vitamin", "vitamins", "vitamine", "protein", "proteine", "pectin", "calcium", "sodium", "potassium",
  "magnesium", "zinc", "mineral", "minerals", "sorbitol", "aspartame", "sucralose", "acesulfame", "stevia", "vanillin",
  "vanilla", "malt", "cacao", "aroma", "natural", "vegetal", "palm", "margarine", "glycerol", "glycerine", "carbonate",
  "citrate", "phosphate", "sulphate", "sulfate", "chloride", "benzoate", "sorbate", "niacin", "riboflavin", "thiamine",
  "thiamin", "folate", "caffeine", "taurine", "guarana", "monosodium", "glutamate", "disodium", "inosinate", "guanylate",
  "carrageenan", "xanthan", "guar", "gelatin", "gelatine", "dextrin", "inulin", "polysorbate", "ascorbic", "citric",
  "lactic", "malic", "tartaric", "phosphoric", "folic", "cola", "kola", "cellulose", "sesame", "tapioca", "quinoa", "msg",
  "mono", "di", "tri", "glycerides", "diglycerides", "ins", "ml", "mg", "kg", "kcal", "nafdac", "hibiscus", "moringa",
  "baobab", "aloe", "vera", "bio",
  // Nigerian foods and local names: read as they are (the lexicons carry the local allergen names).
  "garri", "gari", "zobo", "kunu", "egusi", "ogbono", "ugwu", "iru", "ogiri", "uziza", "suya", "fonio", "acha", "tigernut",
  "dawadawa", "fura", "ukwa", "okpa", "moimoi", "akara", "yaji", "kuka", "tsamiya", "utazi", "ehuru", "uda", "ata", "rodo",
  "tatashe", "efo", "ewedu", "ofada", "tuwo", "amala", "elubo", "fufu", "eba", "kilishi", "dambu", "masa", "agbalumo",
  "ube", "ugba", "okazi", "afang", "oha", "atama", "banga", "kpomo", "ponmo", "shaki", "isi", "ewa", "agoyin", "dodo",
]);

/** Single words from the allergen lexicons (English and local names): known, so never "unrecognised". */
const LEXICON_WORDS: ReadonlySet<string> = new Set(
  Object.values(LEXICONS).flatMap((l) => [...l.terms, ...l.possible].flatMap((t) => normalize(t.replace(/\*/g, "")).match(/[\p{L}]+/gu) ?? [])),
);

export const FOREIGN_MIN = 2;
/** A list this long with at most this share of known words is in a language we have no list for. */
const UNRECOGNISED_MIN_WORDS = 6;
const UNRECOGNISED_MAX_KNOWN = 0.2;
/** This many English words, and at least this share of the foreign count, is a multilingual label with an English list. */
const BILINGUAL_MIN_ENGLISH = 5;
const BILINGUAL_SHARE = 0.6;

const WORDS = /[\p{L}]+/gu;
const LATIN = /\p{Script=Latin}/gu;
const LETTER = /\p{L}/gu;

const SCRIPTS: readonly (readonly [RegExp, string])[] = [
  [/\p{Script=Arabic}/u, "Arabic"],
  [/[\p{Script=Hiragana}\p{Script=Katakana}]/u, "Japanese"],
  [/\p{Script=Hangul}/u, "Korean"],
  [/\p{Script=Han}/u, "Chinese"],
  [/\p{Script=Cyrillic}/u, "Russian or another Cyrillic-script language"],
  [/\p{Script=Devanagari}/u, "Hindi"],
  [/\p{Script=Thai}/u, "Thai"],
  [/\p{Script=Hebrew}/u, "Hebrew"],
  [/\p{Script=Greek}/u, "Greek"],
];

/** The label for a list we can tell is foreign but can't name. */
export const UNRECOGNISED_LANGUAGE = "a language NutriLens can't read";

/** The language of an ingredient list when it isn't English (and so can't be checked), else null. */
export function foreignIngredientLanguage(ingredients: readonly string[]): string | null {
  if (!ingredients.length) return null;
  const raw = ingredients.join(" ");
  // Asked several times per assessment and per option: keep the answer for recent lists.
  const known = detected.get(raw);
  if (known !== undefined) return known;
  const lang = detect(raw);
  if (detected.size > 500) detected.clear();
  detected.set(raw, lang);
  return lang;
}

const detected = new Map<string, string | null>();

function detect(raw: string): string | null {
  const letters = raw.match(LETTER)?.length ?? 0;
  if (!letters) return null;
  // One-letter "words" are E-number and unit debris ("E 322", "5 g").
  const words = new Set((normalize(raw).match(WORDS) ?? []).filter((w) => w.length > 1));
  let english = 0;
  for (const w of words) if (ENGLISH.has(w)) english++;
  // "Water" is also Dutch, so it doesn't make "Tarwebloem, water" English.
  const englishStrict = english - (words.has("water") ? 1 : 0);

  // 1. Mostly another script. A label with an English list beside it still counts as English.
  const latin = raw.match(LATIN)?.length ?? 0;
  if (letters - latin > latin || (letters - latin >= 4 && english === 0)) {
    for (const [re, name] of SCRIPTS) if (re.test(raw)) return name;
    return UNRECOGNISED_LANGUAGE;
  }

  // 2. A language we have words for.
  let best: { lang: string; n: number } | null = null;
  for (const [lang, list] of Object.entries(FOREIGN)) {
    const found = new Set(list.filter((w) => words.has(w)));
    const n = found.size;
    const bilingual = english >= BILINGUAL_MIN_ENGLISH && english >= n * BILINGUAL_SHARE;
    const decisive =
      n >= FOREIGN_MIN ? n > english && !bilingual : n === 1 && englishStrict === 0 && ![...found].some((w) => AMBIGUOUS.has(w));
    if (decisive && (!best || n > best.n)) best = { lang, n };
  }
  if (best) return best.lang;

  // 3. Several words, almost none known.
  if (english === 0 && words.size >= UNRECOGNISED_MIN_WORDS) {
    let known = 0;
    for (const w of words) if (NEUTRAL.has(w) || LEXICON_WORDS.has(w)) known++;
    if (known / words.size <= UNRECOGNISED_MAX_KNOWN) return UNRECOGNISED_LANGUAGE;
  }
  return null;
}
