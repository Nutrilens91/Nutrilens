import type { TrustLevel } from "@nutrilens/rules";
import { decodeEntities } from "./admin-text";

/**
 * Catalogue hygiene (fix plan 2026-11-25, Phase 1). Pure, so search, imports and admin pages
 * share one definition and it can be unit-tested.
 */

// ---------------------------------------------------------------- names (P1-05, P4-14)

const SIZE_ONLY = /^\s*\d+(?:[.,]\d+)?\s*(?:ml|cl|l|ltr|litres?|g|gr|kg|oz|pcs?|x\s*\d+.*)\s*$/i;
const BARCODE_ONLY = /^\s*\d{8,14}\s*$/;
const BOILERPLATE = /\b(?:bb|best before|prd|production|mfg|mfd|manufactured|exp|expiry|batch|lot)\s*(?:date|no\.?)?\s*:|\bnafdac\s*(?:reg(?:istration)?\.?\s*)?(?:no\.?|number)?\s*:?\s*$|\bnafdac reg\b|\bnet (?:wt|weight|content)\b/i;

/**
 * True when a record's name isn't a product name: a barcode, a pack size, label boilerplate
 * ("COCOA POWDER BB Date: A1-8256 Prd Date: NAFDAC REG. NO.:"), or only the brand ("Golden
 * penny"). Such records are hidden from search and queued for review (P1-05).
 */
export function isJunkName(name: string, brand = ""): boolean {
  const n = name.trim();
  if (n.length < 3) return true;
  if (BARCODE_ONLY.test(n) || SIZE_ONLY.test(n)) return true;
  if (BOILERPLATE.test(n)) return true;
  if (!/\p{L}{3,}/u.test(n)) return true;
  if (brand && fold(n) === fold(brand)) return true;
  // "Water", "Milk": a kind of product, not a product name (Retest 1 P1-05).
  if (isGenericName(n)) return true;
  return false;
}

const SMALL = new Set(["and", "or", "of", "with", "in", "for", "the", "a", "an", "to", "de", "per"]);
/** Words kept in capitals (units and initials). */
const KEEP = /^(?:UHT|NAFDAC|MSG|DHA|ARA|UK|USA|NG|XL|XXL|BBQ|[A-Z]\d+|\d+[A-Z]+|E\d{3,4}[A-Z]?|[IVX]+)$/;

function titleWord(w: string, first: boolean): string {
  if (KEEP.test(w)) return w;
  const lower = w.toLowerCase();
  if (!first && SMALL.has(lower)) return lower;
  // Hyphenated words: "COCA-COLA" → "Coca-Cola", but "3-IN-1" → "3-in-1" (short parts stay lower).
  return lower
    .split("-")
    .map((part, i) => (i > 0 && (part.length <= 2 || SMALL.has(part)) ? part : part.replace(/^(\(?)(\p{L})/u, (_m, p: string, c: string) => p + c.toUpperCase())))
    .join("-");
}

/**
 * Title case ("PASTA TWIST", "indomie chicken flavor" → "Pasta Twist", "Indomie Chicken
 * Flavor"). A name with deliberate inner capitals ("McVitie's", "NutriLens") is left as typed.
 */
export function titleCase(s: string): string {
  const t = s.trim().replace(/\s+/g, " ");
  if (/\p{Ll}\p{Lu}/u.test(t)) return t;
  return t
    .split(" ")
    .map((w, i) => titleWord(w, i === 0))
    .join(" ");
}

const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * The name to show (P4-14): consistent title case, with the brand left out of the front of the
 * name when the brand is shown next to it ("Indomie chicken flavor" by indomie → "Chicken
 * Flavor" by "Indomie"). A name that would be empty without the brand keeps it.
 */
export function displayName(name: string, brand: string): string {
  const n = titleCase(name);
  const b = brand.trim();
  if (!b) return n;
  const words = n.split(" ");
  const bWords = b.split(/\s+/).length;
  if (words.length > bWords + 0 && fold(words.slice(0, bWords).join(" ")) === fold(b)) {
    const rest = words.slice(bWords).join(" ").replace(/^[-–:,\s]+/, "");
    // Only when at least two words are left: "Indomie Chicken" stays, "Chicken" alone says too little.
    if (rest && /\p{L}{3,}/u.test(rest) && rest.split(" ").length >= 2) return rest.charAt(0).toUpperCase() + rest.slice(1);
  }
  return n;
}

export function displayBrand(brand: string): string {
  return brand.trim() ? titleCase(brand) : "";
}

// ---------------------------------------------------------------- NAFDAC (P2-15)

const NAFDAC_IN_TEXT = /nafdac\s*(?:reg(?:istration)?\.?)?\s*(?:no\.?|number|#)?\s*[:.]?\s*([A-Z0-9]{2}\s?-\s?\d{3,6}[A-Z]?)/i;

/** A NAFDAC registration number printed in some text ("NAFDAC REG. NO.: A1-8256"), or null. */
export function nafdacIn(...texts: (string | null | undefined)[]): string | null {
  for (const t of texts) {
    const m = t ? NAFDAC_IN_TEXT.exec(t) : null;
    if (m?.[1]) return m[1].replace(/\s+/g, "").toUpperCase();
  }
  return null;
}

// ---------------------------------------------------------------- trust (P0-07, P1-09)

export const TRUST_LABEL: Record<TrustLevel, string> = {
  pack_checked: "Checked against pack",
  auto_checked: "Auto-checked import",
  community: "Community data",
};

export const TRUST_EXPLAINED: Record<TrustLevel, string> = {
  pack_checked:
    "A NutriLens reviewer compared this record with the physical pack, and a second reviewer approved it. Recipes change, so still glance at the pack.",
  auto_checked:
    "Imported from a product database and passed NutriLens's automatic data checks, but nobody has compared it with the physical pack yet. Check the pack.",
  community:
    "Entered by the public on a shared database (such as Open Food Facts) and not yet checked by NutriLens. Values can be missing or wrong: check the pack.",
};

/** Bulk verification from imported data (scripts/ops/refresh-verify-off.ts) isn't a pack check. */
export const BULK_VERIFIED = /^(?:Bulk-verified|Auto-checked)/i;

/**
 * How a version's review note starts when its ingredient list is the usual recipe for that kind of
 * product, not the pack's (the curated list of 2026-12-28, scripts/ops/add-curated.ts). Approving a
 * version checked against the pack writes its own review note, which ends the mark.
 */
export const TYPICAL_RECIPE = "Typical recipe:";
export const isTypicalRecipe = (reviewNote: string | null | undefined): boolean => (reviewNote ?? "").startsWith(TYPICAL_RECIPE);

/**
 * The one trust scale. A bulk-checked version is "Auto-checked import" whatever the product's
 * status: migration 0020 sets those products back to unverified (fix list 2026-11-28 P0-5), and
 * they still passed the automatic checks.
 */
export function trustLevel(o: { status: string; source: string; reviewNote?: string | null }): TrustLevel {
  if (BULK_VERIFIED.test(o.reviewNote ?? "")) return "auto_checked";
  if (o.status === "verified") return "pack_checked";
  if (o.source === "foodinfo") return "auto_checked";
  return "community";
}

// ---------------------------------------------------------------- countries (P1-01, P1-02)

/** "en:nigeria" → "nigeria"; drops "xx:" and unknown tags. */
export function cleanCountryTags(tags: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const t of tags) {
    if (typeof t !== "string") continue;
    const m = /^en:([a-z-]{2,40})$/.exec(t.trim().toLowerCase());
    if (m?.[1] && m[1] !== "world" && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

/** Readable "United Kingdom" from "united-kingdom". */
export function countryName(slug: string): string {
  return slug
    .split("-")
    .map((w) => (w === "and" || w === "of" ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

/** "xx:fanta" → "Fanta" (OFF's language-less tags, P1-02). */
export function cleanTagText(s: string): string {
  return s.replace(/^[a-z]{2}:/i, "").replace(/-/g, " ").trim();
}

// ---------------------------------------------------------------- certifications (P2-16)

const CERT_TAGS: Readonly<Record<string, string>> = {
  "en:halal": "halal",
  "en:kosher": "kosher",
  "en:vegan": "vegan",
  "en:vegetarian": "vegetarian",
  "en:organic": "organic",
  "en:gluten-free": "gluten-free",
  "en:no-gluten": "gluten-free",
  "en:fairtrade": "fairtrade",
  "en:fair-trade": "fairtrade",
  "en:son-certified": "SON certified",
};

export function certificationsFrom(labelTags: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const t of labelTags) {
    if (typeof t !== "string") continue;
    const c = CERT_TAGS[t.toLowerCase()];
    if (c && !out.includes(c)) out.push(c);
  }
  return out;
}

// ---------------------------------------------------------------- foreign records (P1-01)

/**
 * Letters that appear in German, Czech, Polish and Nordic product names but not in names on
 * Nigerian packs ("Rapsöl", "Mletý drůbeží řízek"). Open Food Facts sometimes tags such records
 * as sold in Nigeria too; the tag alone then isn't enough to show them by default.
 */
export const FOREIGN_NAME_LETTERS = "äöüßřůýčšžěťďňłąęćńśźżåøæœ";
const FOREIGN_NAME = new RegExp(`[${FOREIGN_NAME_LETTERS}]`, "i");

export function looksForeignName(name: string): boolean {
  return FOREIGN_NAME.test(name);
}

// ---------------------------------------------------------------- Retest 1 (2026-11-25)

/** Words that put a name in French, Spanish or Portuguese ("Agua embotellada", "Eau minérale naturelle"). */
const FOREIGN_WORDS = new Set([
  "agua", "embotellada", "leche", "zumo", "bebida", "refresco", "sin", "con", "eau", "minerale", "naturelle", "lait", "poudre", "jus", "boisson",
  "gazeuse", "sucre", "citronnee", "avec", "sans", "entier", "ecreme", "galletas", "chocolat", "cerveza", "bebidas", "suco",
  // Retest 2 R2: Czech and Spanish names without accented letters.
  "bez", "laktozy", "jogurt", "jahodovy", "smetanovy", "mleko", "tinto", "verano", "vino", "blanco", "limon", "naranja",
]);
const foldWord = (s: string) => s.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");

/** True when a name is in another language (Retest 1 P1-01): letters or words not found on Nigerian packs. */
export function looksForeignLanguage(name: string): boolean {
  if (looksForeignName(name)) return true;
  return foldWord(name)
    .split(/[^\p{L}]+/u)
    .some((w) => FOREIGN_WORDS.has(w));
}

/**
 * Brands sold on Nigerian shelves (Retest 1 N4: Dano was hidden as "not sold here"). A record of
 * one of these counts as sold in Nigeria unless its name is in another language. Not proof of the
 * Nigerian recipe: that needs a NAFDAC number, a 615 barcode or a reviewer.
 */
export const NIGERIAN_BRANDS: readonly string[] = [
  "dangote", "honeywell", "golden penny", "nestle", "milo", "maggi", "golden morn", "nescafe", "cadbury", "bournvita", "indomie", "dufil",
  "peak", "three crowns", "kings", "devon kings", "power oil", "mamador", "gino", "la casera", "chi", "chivita", "hollandia", "maltina",
  "amstel malta", "malta guinness", "guinness", "fayrouz", "dano", "arla", "cowbell", "loya", "nutzy", "elex", "demiller", "aquarina",
  "eva", "faro", "swan", "nestle pure life", "pure life", "aquafina", "coca cola", "coca-cola", "fanta", "sprite", "pepsi", "mirinda",
  "7up", "lucozade", "ribena", "knorr", "onga", "mr chef", "bigi", "viju", "beloxxi", "yale", "oxford", "checkers", "mama gold",
  "dangote sugar", "st louis", "semovita", "golden terra", "tasty tom", "tomato king", "sunola", "laziz", "spar", "nasco", "minimie",
  "chiki", "titus", "geisha", "ovaltine", "lipton", "top tea", "kellogg", "kellogg's", "nutri c",
];

export function isNigerianBrand(brand: string, name = ""): boolean {
  const text = ` ${foldWord(`${brand} ${name}`).replace(/[^\p{L}\p{N}' -]+/gu, " ").replace(/\s+/g, " ")} `;
  return NIGERIAN_BRANDS.some((b) => text.includes(` ${b} `));
}

/** Brand spellings seen in imports, and brands that aren't brands (Retest 1 P1-05). */
const BRAND_FIXES: Readonly<Record<string, string>> = {
  indomir: "Indomie",
  mili: "Milo",
  // Retest 2 (P1-05): the maker where the record's "brand" is the product itself.
  devon: "Devon Kings",
  "amstel malta": "Nigerian Breweries",
  maltina: "Nigerian Breweries",
  "malta guinness": "Guinness Nigeria",
  ch0bani: "Chobani",
  cowbelle: "Cowbell",
  keyllogs: "Kellogg's",
  "kellogg's, keyllogs": "Kellogg's",
  nestle: "Nestlé",
  // Retest 3 P1-05: Golden Morn under four spellings.
  "nestle nutrition": "Nestlé",
  "nestle nigeria": "Nestlé",
  "nestle nigeria plc": "Nestlé",
  "golden morn": "Nestlé",
  // Retest 4 C6: Mirinda is a PepsiCo brand.
  mirinda: "PepsiCo",
};

/** A shop, not a maker ("Eni Stores" on Mirinda Pineapple, Retest 4 C6). */
const RETAILER = /\b(?:stores?|supermarkets?|hypermarkets?|mart|shop|shops|mall|retail)\b/i;

/**
 * Product lines filed under another company's brand on import (fix list 2026-11-28: Bigi Cola
 * and Aquarina were listed under Coca-Cola). The name decides: a name starting with one of these
 * gets this brand, whatever the record says.
 */
const BRAND_FROM_NAME: readonly [RegExp, string][] = [
  [/^bigi\b/i, "Bigi"],
  [/^aquarina\b/i, "Aquarina"],
];

/** The brand a product's name says it is, when that overrides the record (see BRAND_FROM_NAME). */
export function brandFromName(name: string): string | null {
  const n = name.trim();
  for (const [re, brand] of BRAND_FROM_NAME) if (re.test(n)) return brand;
  return null;
}

/** A cleaned brand: typos fixed, junk ("Hope it's original?") and shop names dropped, the first of a list kept. */
export function cleanBrand(brand: string): string {
  let b = brand.split(",")[0]?.trim() ?? "";
  if (!b || /[?!]/.test(b) || b.split(/\s+/).length > 4 || isJunkName(b)) b = "";
  // The brand is then worked out from the name (catalogue.ts toProduct).
  if (RETAILER.test(b) && !NIGERIAN_BRANDS.includes(foldWord(b))) b = "";
  const fix = BRAND_FIXES[foldWord(b)];
  return fix ?? b;
}

/** A brand worked out from the name when the record has none ("Peak Milk Powder" → Peak). */
export function inferBrand(name: string): string {
  const n = ` ${foldWord(name).replace(/[^\p{L}\p{N}' -]+/gu, " ")} `;
  const hit = [...NIGERIAN_BRANDS].sort((a, b) => b.length - a.length).find((b) => b.length > 3 && n.startsWith(` ${b} `));
  return hit ? titleCase(hit) : "";
}

/** "Fearless Energy Drink 500mle", "Swan Water 75ml" → the name without the pack size. */
export function stripSize(name: string): string {
  // A zero typed for an "o" inside a word ("Ch0bani"), Retest 2 P1-05.
  name = name.replace(/(?<=\p{L})0(?=\p{L})/gu, "o");
  const s = name.replace(/\s*[-–,(]?\s*\d+(?:[.,]\d+)?\s*(?:mle|ml|cl|l|ltr|litres?|g|gr|grams?|kg)\b\.?\)?\s*$/i, "").trim();
  return s.length >= 3 ? s : name;
}

/** Names that are only a kind of product ("Water", "Milk"): not enough to tell products apart. */
const GENERIC_NAMES = new Set(["water", "milk", "sugar", "rice", "oil", "salt", "flour", "bread", "juice", "drink", "noodles", "beer", "spread", "margarine", "malt", "tea", "coffee", "biscuit", "biscuits"]);
export function isGenericName(name: string): boolean {
  return GENERIC_NAMES.has(foldWord(name).trim());
}

/**
 * Label boilerplate that isn't an ingredient (Retest 1 N8): "For allergens, see ingredients in
 * bold", "May contain made in a factory…" (a "may contain" with nothing it may contain).
 */
export function cleanIngredientText(raw: string): string {
  const text = decodeEntities(raw);
  // A mineral analysis or a nutrition panel isn't an ingredient list (fix list 2026-11-28 P1-6:
  // Pure Life's ingredients held "Magnesium <0.6, Sodium <8.6, …"; Aquarina's a nutrition panel).
  if (looksLikeAnalysis(text)) return "";
  return text
    .replace(/\bfor allergens,? (?:including cereals containing gluten,? )?see (?:the )?ingredients(?: highlighted)?(?: in bold)?\.?/gi, " ")
    .replace(/\ballergy advice:? for allergens,? see [^.]*\.?/gi, " ")
    .replace(/\bnutrition facts\b[\s\S]*$/i, " ")
    // A barcode printed beside the list and read in with it ("… Salt 6 154000 127152").
    .replace(/[\s,;:.\-]*(?<![\d.,%])\d(?:[ \-]?\d){7,13}\s*\.?\s*$/, "")
    // The same in the middle of the text ("… Salt 6 154000 127152. Allergy advice: peanuts"):
    // twelve to fourteen digits in a row are a barcode, never an amount.
    .replace(/\s*(?<![\d.,%])\d(?:[ \-]?\d){11,13}(?![\d%]|[ \-]?\d)/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

const MINERAL_READING = /^(?:calcium|magnesium|sodium|potassium|sulphates?|sulfates?|bicarbonates?|hydrogen carbonate|chlorides?|nitrates?|fluorides?|silica|tds|total dissolved solids|dry residue)\s*(?:\(\w+\))?\s*[:=]?\s*[<>≤≥]?\s*\d/i;

/**
 * Text imported with HTML entities still in it ("Magnesium &lt;0.6"): shown as typed ("<0.6").
 * One implementation (single pass, so "&amp;lt;" stays "&lt;"), shared with the admin pages.
 */
export { decodeEntities };

/**
 * True when "ingredients" text is really a mineral analysis or a nutrition panel: it starts like
 * one, or most of its parts are an amount with a unit. Real ingredient lists name ingredients and
 * only sometimes give a percentage.
 */
export function looksLikeAnalysis(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (/^(?:nutrition (?:facts|information)|typical (?:analysis|values)|mineral (?:analysis|composition)|chemical analysis|analysis)\b/i.test(t)) return true;
  const parts = t.split(/[,;\n]+/).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 3) return false;
  // Percentages are normal in ingredient lists ("Sugar (11%)"): count mg, g, kcal, mg/l and pH
  // only, and "Calcium 32", "Sodium <8.6" (a water's mineral analysis without units).
  const units = parts.filter(
    (p) => /\d\s*(?:mg\/l|mg\/litre|µg\/l|mg|kcal|kj|ppm)(?![\p{L}])|\d\s*g(?![\p{L}])|\bph\b/iu.test(p) || MINERAL_READING.test(p),
  ).length;
  return units >= 3 && units / parts.length >= 0.5;
}

export function cleanMayContain(raw: string): string {
  const text = decodeEntities(raw).trim();
  // "May contain made in a factory that also…" → "Made in a factory that also…"
  const t = text.replace(/^may contain\s+(?=made in|produced in|manufactured in|packed in)/i, "").replace(/^\w/, (c) => c.toUpperCase());
  // A factory note that names nothing it may contain says nothing (Retest 3 N8: Coca-Cola's
  // "Made in a factory").
  return /^(?:made|produced|manufactured|packed) in an? (?:factory|facility|plant)\.?$/i.test(t.trim()) ? "" : t;
}

/**
 * Typical caffeine per 100 ml when the label gives none (Retest 1 P2-11), clearly marked as an
 * estimate: colas about 10 mg, energy drinks about 32 mg (EFSA 2015 survey values).
 */
export function caffeineEstimate(p: { categoryId: string; name: string; ingredients: readonly string[]; kind: string }): number | null {
  const text = `${p.name} ${p.ingredients.join(" ")}`.toLowerCase();
  if (/\bdecaf|caffeine[- ]free\b/.test(text)) return null;
  if (p.categoryId === "energy-drinks" || /energy drink/.test(text)) return 32;
  if (p.kind === "drink" && /\bcola\b|coca-cola|pepsi/.test(text) && !/zero caffeine/.test(text)) return 10;
  return null;
}

/**
 * A category that contradicts the unit (Retest 1 P1-06): liquid milk filed under milk powder,
 * a powder sachet filed under liquid milk.
 */
export function fixedCategory(categoryId: string, kind: string, packSize: number | null): string {
  if (categoryId === "milk-powder" && kind === "drink") return "milk";
  if (categoryId === "milk" && kind === "food" && (packSize ?? 0) > 0 && (packSize ?? 0) <= 50) return "milk-powder";
  return categoryId;
}
