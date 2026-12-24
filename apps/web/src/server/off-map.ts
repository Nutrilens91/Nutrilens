/**
 * Open Food Facts → NutriLens mapping. Pure (no I/O) so it can be unit-tested.
 *
 * OFF data is community-entered and unchecked (loophole D4): products made from it are
 * "unverified", carry an "Open Food Facts" badge and attribution (D5), and are never
 * offered as alternatives until a reviewer verifies them.
 */
import { normaliseLabel, parseBarcode, type ExtraNutrients, type LabelBasis, type LabelInput, type NormalisedLabel, type ProductKind } from "@nutrilens/rules";
import { brandFromName, certificationsFrom, cleanCountryTags, cleanIngredientText, cleanMayContain, cleanTagText, displayBrand, displayName, isJunkName, nafdacIn } from "../lib/catalogue-quality";
import { categorise, correctionNote, CORRECTIONS, NOT_FOOD } from "./categorise";

/** OFF category tags → our leaf categories. Unknown → "uncategorised" (no alternatives). */
const CATEGORY_MAP: [tag: string, ours: string][] = [
  ["en:instant-noodles", "instant-noodles"],
  ["en:malt-beverages", "malt-drinks"],
  ["en:malt-drinks", "malt-drinks"],
  ["en:chocolate-drinks", "chocolate-drinks"],
  ["en:cocoa-and-chocolate-powders", "chocolate-drinks"],
  ["en:sodas", "soft-drinks"],
  ["en:carbonated-drinks", "soft-drinks"],
  ["en:fruit-juices", "juice-drinks"],
  ["en:juices-and-nectars", "juice-drinks"],
  ["en:fruit-based-beverages", "juice-drinks"],
  ["en:yogurt-drinks", "yoghurt-drinks"],
  ["en:drinkable-yogurts", "yoghurt-drinks"],
  ["en:milk-powders", "milk-powder"],
  ["en:powdered-milks", "milk-powder"],
  ["en:waters", "water"],
  ["en:biscuits", "biscuits"],
  ["en:cookies", "biscuits"],
  ["en:breakfast-cereals", "breakfast-cereals"],
  ["en:breads", "bread"],
  ["en:crisps", "snacks"],
  ["en:chips-and-fries", "snacks"],
  ["en:salty-snacks", "snacks"],
  ["en:bouillon-cubes", "seasoning-cubes"],
  ["en:stock-cubes", "seasoning-cubes"],
  ["en:tomato-pastes", "tomato-paste"],
  ["en:spreads", "spreads"],
  ["en:pastas", "pasta"],
  ["en:spaghetti", "pasta"],
  ["en:macaroni", "pasta"],
  ["en:crackers", "biscuits"],
  // Listed after "salty-snacks" on Open Food Facts, so the more specific tag wins.
  ["en:biscuits-and-crackers", "biscuits"],
  ["en:crackers-appetizers", "biscuits"],
  ["en:wafers", "biscuits"],
  ["en:popcorn", "snacks"],
  ["en:plantain-chips", "snacks"],
  ["en:dried-milks", "milk-powder"],
  ["en:cocoa-powders", "chocolate-drinks"],
  ["en:instant-chocolate-drinks", "chocolate-drinks"],
  ["en:energy-drinks", "energy-drinks"],
  ["en:tomato-purees", "tomato-paste"],
  ["en:tomato-concentrates", "tomato-paste"],
  // Staples (migration 0006). Unknown ids fall back to "uncategorised" where they don't exist.
  ["en:rices", "rice"],
  ["en:flours", "flour"],
  ["en:semolinas", "flour"],
  ["en:cassava-flours", "flour"],
  ["en:vegetable-oils", "cooking-oil"],
  ["en:palm-oils", "cooking-oil"],
  ["en:canned-fishes", "canned-fish"],
  ["en:sardines", "canned-fish"],
  ["en:canned-sardines", "canned-fish"],
  ["en:sugars", "sugar"],
  ["en:custards", "custard"],
  ["en:custards-and-pastry-creams", "custard"],
  // Generic: a more specific tag (juice, malt, energy drink) wins when OFF has one.
  ["en:sweetened-beverages", "soft-drinks"],
  ["en:margarines", "spreads"],
  ["en:peanut-butters", "spreads"],
  ["en:dessert-mixes", "custard"],
  ["en:sauces", "sauces"],
  ["en:ketchup", "sauces"],
  ["en:mayonnaises", "sauces"],
  ["en:confectioneries", "confectionery"],
  ["en:candies", "confectionery"],
  ["en:chocolates", "confectionery"],
  ["en:milks", "milk"],
  ["en:evaporated-milks", "milk"],
  ["en:teas", "tea-coffee"],
  ["en:coffees", "tea-coffee"],
];

const BOTTLED_WATER = /\b(?:table|drinking|spring|mineral|pure|bottled|sachet|sparkling|soda|purified|still|premium) water\b|^\s*water\s*$|\bclub soda\b/i;
const NOT_PLAIN_WATER = /\b(?:tonic|coconut|flavou?red|lemon|lime|orange|berry|fruit|vitamin)\b|\b(?:in|with) (?:spring )?water\b/i;

export interface OffImport {
  gtin: string;
  name: string;
  brand: string;
  kind: ProductKind;
  categoryId: string;
  packSize: number | null;
  ingredientsText: string;
  mayContain: string;
  basis: LabelBasis;
  servingSize: number | null;
  label: Record<string, number | null>;
  normalised: NormalisedLabel;
  sourceRef: string;
  /** The rest of the label as the source gave it (same basis as `label`), fix plan P2. */
  extraInput?: ExtraNutrients;
  /** Facts about the product (fix plan P0-01, P1-01, P2-15…P2-17). */
  facts?: ProductFacts;
  /** A picture of the pack on the source's own host (Foodinfo), shown with its attribution. */
  imageUrl?: string | null;
  /** The source's own category, as it states it (Foodinfo's subcategory): kept for the recommender. */
  sourceCategory?: string | null;
  /** The source's processing grade (NOVA) as it states it ("Ultra-processed"…): kept for the recommender. */
  processingGrade?: string | null;
}

export interface ProductFacts {
  /** "nigeria", "united-kingdom"… where the source says it is sold. */
  countries: string[];
  certifications: string[];
  nafdac: string | null;
  manufacturer: string | null;
  madeIn: string | null;
}

type Json = Record<string, unknown>;

const str = (v: unknown, max = 2000): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const num = (v: unknown): number | null => {
  // Number("") is 0: an empty value is missing, not zero (re-audit H3).
  if (typeof v === "string" && !v.trim()) return null;
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

function humanTag(tag: string): string {
  return tag.replace(/^[a-z]{2}:/, "").replace(/-/g, " ");
}

/**
 * OFF allergen taxonomy → words our lexicons match as a definite allergen (audit C2). Without
 * this, en:nuts became "nuts", which only matched as a *possible* tree nut (Caution, not Not
 * suitable), and untranslated tags (fr:lait) matched nothing at all.
 */
const ALLERGEN_TAG: Readonly<Record<string, string>> = {
  "en:nuts": "tree nuts", "en:tree-nuts": "tree nuts", "en:peanuts": "peanuts", "en:gluten": "gluten",
  "en:milk": "milk", "en:eggs": "egg", "en:fish": "fish", "en:crustaceans": "crustaceans", "en:molluscs": "molluscs",
  "en:soybeans": "soybeans", "en:sesame-seeds": "sesame", "en:mustard": "mustard", "en:celery": "celery",
  "en:lupin": "lupin", "en:sulphur-dioxide-and-sulphites": "sulphites",
  // Common untranslated tags (French and Spanish labels).
  "fr:lait": "milk", "fr:oeufs": "egg", "fr:oeuf": "egg", "fr:gluten": "gluten", "fr:ble": "wheat", "fr:arachides": "peanuts",
  "fr:arachide": "peanuts", "fr:fruits-a-coque": "tree nuts", "fr:noisettes": "hazelnut", "fr:amandes": "almond",
  "fr:soja": "soy", "fr:sesame": "sesame", "fr:poisson": "fish", "fr:crustaces": "crustaceans", "fr:mollusques": "molluscs",
  "fr:moutarde": "mustard", "fr:celeri": "celery", "fr:lupin": "lupin", "fr:sulfites": "sulphites",
  "es:leche": "milk", "es:huevo": "egg", "es:huevos": "egg", "es:gluten": "gluten", "es:trigo": "wheat", "es:cacahuete": "peanuts",
  "es:frutos-de-cascara": "tree nuts", "es:soja": "soy", "es:sesamo": "sesame", "es:pescado": "fish", "es:mostaza": "mustard",
};

/** Readable allergen words for OFF tags; unknown tags are kept as they are (still shown). */
export function allergenWords(tags: readonly string[]): string[] {
  // "en:none" is how OFF says there are none (it became "May contain none").
  const out = tags.filter((t) => !/^[a-z]{2}:(?:none|aucun|ninguno)$/i.test(t)).map((t) => {
    const key = t.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");
    return ALLERGEN_TAG[key] ?? humanTag(t);
  });
  return [...new Set(out)];
}

const POWDER_TAGS: ReadonlySet<string> = new Set([
  "en:dehydrated-beverages", "en:instant-beverages", "en:beverage-preparations", "en:milk-powders", "en:cocoa-and-chocolate-powders",
  "en:powdered-milks", "en:instant-coffees", "en:cocoa-powders", "en:chocolate-powders", "en:dried-products-to-be-rehydrated",
]);

/**
 * Open Food Facts records that carry another product's name, by barcode. The name here was
 * worked out from the record's own ingredient list (and the brand from the barcode's company
 * prefix), not from the pack, so the product says so and is never verified in bulk.
 */
export const NAME_FIXES: ReadonlyMap<string, { name: string; brand: string }> = new Map([
  // Named as a German caffeine supplement by "RINGANA"; the ingredients are a pineapple and
  // coconut juice drink and the barcode is from Chi Limited's range (Nigeria, 6151100 05…).
  ["6151100051219", { name: "Pineapple and coconut fruit drink", brand: "Chi" }],
]);
export const NAME_FIX_NOTE = "The name on Open Food Facts belonged to another product. This name comes from the ingredient list; check the pack.";

/** Returns null when OFF has too little to show (no name). */
/** The largest pack size taken from Open Food Facts, in g or ml (a 50 kg sack of rice). */
export const MAX_PACK_SIZE = 50_000;

export function mapOffProduct(gtin: string, body: unknown, baseUrl = "https://world.openfoodfacts.org"): OffImport | null {
  if (!body || typeof body !== "object") return null;
  const root = body as Json;
  if (root.status !== 1 && root.status !== "success") return null;
  const p = root.product as Json | undefined;
  if (!p || typeof p !== "object") return null;

  const renamed = NAME_FIXES.get(gtin);
  const name = renamed?.name ?? (str(p.product_name_en, 200) || str(p.product_name, 200));
  if (!name) return null;
  // A product line filed under another company's brand (Bigi Cola under Coca-Cola, fix list 2026-11-28).
  const brand = renamed?.brand ?? brandFromName(name) ?? str(p.brands, 200).split(",")[0]?.trim() ?? "";

  const tags = Array.isArray(p.categories_tags) ? (p.categories_tags as unknown[]).filter((t): t is string => typeof t === "string") : [];
  const unit = str(p.product_quantity_unit, 10).toLowerCase();
  // Drink powders are tagged as beverages but are labelled, and scored, per 100 g.
  const powder = tags.some((t) => POWDER_TAGS.has(t)) && !["ml", "cl", "l"].includes(unit);
  let kind: ProductKind = !powder && (tags.includes("en:beverages") || ["ml", "cl", "l"].includes(unit)) ? "drink" : "food";
  // Most specific tag wins: OFF lists categories from general to specific.
  let categoryId = "uncategorised";
  for (const t of [...tags].reverse()) {
    const hit = CATEGORY_MAP.find(([tag]) => tag === t);
    if (hit) {
      categoryId = hit[1];
      break;
    }
  }
  // Bottled and sachet water often has no category in OFF: recognise it by name, so it gets the
  // water assessment and the right threshold table. Tonic, coconut and flavoured waters don't.
  if (categoryId === "uncategorised" && BOTTLED_WATER.test(name) && !NOT_PLAIN_WATER.test(name)) {
    categoryId = "water";
    kind = "drink";
  }

  // Most records for Nigeria carry no usable tag: work the category out from the name, and
  // leave out what NutriLens doesn't file (a wine tagged "beverages" isn't a soft drink).
  const guess = categorise({ name, offTags: tags, mapped: categoryId, barcode: gtin });
  // Soap, shampoo, eye drops: not something a food checker should show at all.
  if (guess && guess.categoryId === null && guess.reason === NOT_FOOD) return null;
  let fromName = false;
  let corrected: string | null = null;
  if (guess) {
    categoryId = guess.categoryId ?? "uncategorised";
    fromName = guess.categoryId !== null && guess.basis === "name";
    if (guess.categoryId !== null && guess.basis === "review") corrected = correctionNote(CORRECTIONS.get(gtin)?.why ?? "");
    // A category that is always liquid makes it a drink, unless the tags say it is a powder.
    if (guess.categoryId !== null && guess.kind && !powder) kind = guess.kind;
  }

  let packSize = num(p.product_quantity);
  if (packSize !== null && unit === "cl") packSize *= 10;
  if (packSize !== null && (unit === "l" || unit === "kg")) packSize *= 1000;
  if (packSize !== null && packSize <= 0) packSize = null;
  // Nothing a shop sells is bigger than a 50 kg sack: "70 kg" on a pack of noodles is a mistyped
  // unit. Which unit was meant can't be known, so the size is left off instead of guessed.
  if (packSize !== null && packSize > MAX_PACK_SIZE) packSize = null;

  const n = (p.nutriments ?? {}) as Json;
  const has100 = ["energy-kcal_100g", "energy-kj_100g", "energy_100g", "sugars_100g", "fat_100g", "salt_100g", "sodium_100g", "fiber_100g"].some(
    (k) => num(n[k]) !== null,
  );
  const per = has100 ? "_100g" : "_serving";
  const servingSize = num(p.serving_quantity);
  const basis: LabelBasis = has100 ? "100g" : "serving";
  const pick = (k: string) => num(n[`${k}${per}`]);
  const label: Record<string, number | null> = {
    energyKcal: pick("energy-kcal"),
    energyKj: pick("energy-kj") ?? pick("energy"),
    fat: pick("fat"),
    saturates: pick("saturated-fat"),
    sugars: pick("sugars"),
    salt: pick("salt"),
    sodium: pick("sodium"),
    carbs: pick("carbohydrates"),
    protein: pick("proteins"),
    fibre: pick("fiber"),
  };
  // The rest of the label (fix plan P2-03…P2-13). OFF stores minerals and cholesterol in g.
  const scaled = (k: string, f: number) => {
    const v = pick(k);
    return v === null ? null : Math.round(v * f * 1000) / 1000;
  };
  const extraInput: ExtraNutrients = {
    sodium_mg: scaled("sodium", 1000),
    trans_fat_g: pick("trans-fat"),
    cholesterol_mg: scaled("cholesterol", 1000),
    potassium_mg: scaled("potassium", 1000),
    phosphorus_mg: scaled("phosphorus", 1000),
    added_sugars_g: pick("added-sugars"),
    caffeine_mg: scaled("caffeine", 1000),
    alcohol_abv: num(n["alcohol_100g"]) ?? num(n["alcohol_value"]) ?? num(n["alcohol"]),
    iron_mg: scaled("iron", 1000),
    calcium_mg: scaled("calcium", 1000),
    folate_ug: scaled("folates", 1_000_000) ?? scaled("vitamin-b9", 1_000_000),
  };
  const input: LabelInput = { kind, basis, servingSize, ...label, extra: extraInput };
  const normalised = normaliseLabel(input);

  // Allergens OFF lists as *contained* are kept as an allergy statement so they are matched
  // like ingredients (conservative). Traces become the "may contain" text.
  // Cleaned on the way in (fix list 2026-11-28 P1-6): HTML entities decoded ("&lt;0.6"), and a
  // mineral analysis or nutrition panel in the ingredients field dropped.
  const english = cleanIngredientText(str(p.ingredients_text_en, 4000));
  let ingredientsText = english || cleanIngredientText(str(p.ingredients_text, 4000));
  // The language OFF records for the list (audit C1). The rules engine also detects foreign
  // lists itself (older imports and the snapshot have no language), and treats them as unchecked.
  const lc = str(p.ingredients_lc, 10).toLowerCase() || str(p.lang, 10).toLowerCase();
  const foreignList = !english && !!ingredientsText && !!lc && lc !== "en";
  const allergens = Array.isArray(p.allergens_tags) ? (p.allergens_tags as unknown[]).filter((t): t is string => typeof t === "string") : [];
  if (allergens.length) ingredientsText = `${ingredientsText}${ingredientsText ? ". " : ""}Allergy advice: ${allergenWords(allergens).join(", ")}`;
  const traces = Array.isArray(p.traces_tags) ? (p.traces_tags as unknown[]).filter((t): t is string => typeof t === "string") : [];
  const mayContain = cleanMayContain(traces.length ? `May contain ${allergenWords(traces).join(", ")}` : str(p.traces, 300) ? `May contain ${str(p.traces, 300)}` : "");

  const notes = [...normalised.notes, "From Open Food Facts; not yet checked by NutriLens."];
  if (renamed) notes.push(NAME_FIX_NOTE);
  if (foreignList) notes.push(`The ingredient list on Open Food Facts isn't in English (language: ${lc}), so it can't be fully checked.`);
  if (categoryId !== "uncategorised") notes.push(corrected ? corrected : fromName ? "Category worked out from the product's name; not yet checked by NutriLens." : "Category matched from Open Food Facts tags.");

  return {
    gtin,
    name,
    brand,
    kind,
    categoryId,
    packSize,
    ingredientsText,
    mayContain,
    basis,
    servingSize,
    label,
    normalised: { ...normalised, notes },
    sourceRef: `${baseUrl.replace(/\/$/, "")}/product/${gtin}`,
    extraInput,
    facts: {
      countries: cleanCountryTags(Array.isArray(p.countries_tags) ? (p.countries_tags as unknown[]) : []),
      certifications: certificationsFrom(Array.isArray(p.labels_tags) ? (p.labels_tags as unknown[]) : []),
      nafdac: nafdacIn(str(p.emb_codes, 300), str(p.product_name, 300), str(p.generic_name, 300), str(p.ingredients_text, 4000)),
      manufacturer: str(p.brand_owner, 200) || null,
      madeIn: str(p.manufacturing_places, 80) || null,
    },
  };
}

// ---------------------------------------------------------------- name search

/**
 * A name-search candidate from Open Food Facts' search service. Search hits carry partial
 * data (often no ingredients), so they are never imported or scored as they are: opening one
 * goes through the barcode lookup, which fetches and imports the full record.
 */
export interface OffSearchHit {
  gtin: string;
  name: string;
  brand: string;
  /** OFF says it is sold in Nigeria. False means "not tagged", not "not sold". */
  taggedNigeria: boolean;
  /** Up to 3 countries OFF lists it as sold in, as readable names. */
  countries: string[];
}

export const OFF_SEARCH_FIELDS = ["code", "product_name", "product_name_en", "brands", "countries_tags"].join(",");

const titleCase = (s: string) => s.replace(/\b\p{L}/gu, (c) => c.toUpperCase());

/**
 * Maps a Search-a-licious reply to candidates, whatever country they come from. Drops hits
 * without a name, with a barcode that fails its check digit, or with an in-store code
 * (GS1 prefix 02x/2xx: only unique inside one shop, so it can't identify a product), plus
 * duplicates and barcodes in `exclude` (already shown from our catalogue).
 */
export function mapOffSearchHits(body: unknown, exclude: Iterable<string> = [], max = 8): OffSearchHit[] {
  if (!body || typeof body !== "object") return [];
  const hits = (body as Json).hits;
  if (!Array.isArray(hits)) return [];
  const seen = new Set(exclude);
  const out: OffSearchHit[] = [];
  for (const h of hits) {
    if (out.length >= max) break;
    if (!h || typeof h !== "object") continue;
    const p = h as Json;
    const parsed = parseBarcode(str(p.code, 20));
    if (!parsed.ok) continue;
    const gtin = parsed.gtin;
    if (/^0?2/.test(gtin) || seen.has(gtin)) continue;
    const rawName = cleanTagText(str(p.product_name_en, 200) || str(p.product_name, 200));
    const brands = Array.isArray(p.brands) ? p.brands.filter((b): b is string => typeof b === "string").join(",") : str(p.brands, 200);
    // OFF's language-less tags ("xx:fanta") and junk names never reach the page (fix plan P1-02, P1-05).
    const brandText = displayBrand(cleanTagText(str(brands.split(",")[0], 100)));
    if (!rawName || isJunkName(rawName, brandText)) continue;
    const name = displayName(rawName, brandText);
    const tags = Array.isArray(p.countries_tags) ? (p.countries_tags as unknown[]).filter((t): t is string => typeof t === "string") : [];
    seen.add(gtin);
    out.push({
      gtin,
      name,
      brand: brandText,
      taggedNigeria: tags.includes("en:nigeria"),
      countries: tags.filter((t) => t.startsWith("en:")).slice(0, 3).map((t) => titleCase(humanTag(t))),
    });
  }
  return out;
}

export const OFF_FIELDS = [
  "product_name", "product_name_en", "brands", "categories_tags", "product_quantity", "product_quantity_unit",
  "ingredients_text", "ingredients_text_en", "ingredients_lc", "lang", "allergens_tags", "traces", "traces_tags", "nutriments", "serving_quantity",
  // Fix plan 2026-11-25: where it is sold, marks on the pack, maker, NAFDAC number (in emb_codes).
  "countries_tags", "labels_tags", "brand_owner", "manufacturing_places", "emb_codes", "generic_name",
].join(",");
