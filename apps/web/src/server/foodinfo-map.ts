/**
 * Foodinfo (hellofoodinfo.com) → NutriLens mapping. Pure (no I/O) so it can be unit-tested.
 *
 * Foodinfo is a Nigerian food database with label data, NAFDAC registry details and a NOVA
 * processing grade. Its data is used under a commercial licence (see foodinfo.ts): products are
 * stored "unverified" with Foodinfo attribution, and staff verify them like any import.
 *
 * Field reference: https://hellofoodinfo.com/docs/response-schema (read 2026-11-19).
 */
import {
  columnMismatches,
  columnsDisagree,
  normaliseLabel,
  parseBarcode,
  parseIngredients,
  type ExtraNutrientKey,
  type ExtraNutrients,
  type LabelBasis,
  type LabelInput,
  type ProductKind,
} from "@nutrilens/rules";
import { foodinfoImageUrl } from "../lib/foodinfo-image";
import type { OffImport } from "./off-map";

type Json = Record<string, unknown>;

const str = (v: unknown, max = 2000): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const num = (v: unknown): number | null => {
  // Number("") is 0: an empty value is missing, not zero (re-audit H3).
  if (typeof v === "string" && !v.trim()) return null;
  const n = typeof v === "string" ? Number(v.replace(",", ".")) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};
/** Foodinfo uses "N/A", "None" and "" for "nothing on the label". */
const real = (s: string) => (/^(?:n\/?a|none|nil|null|-|not declared|not_declared)$/i.test(s) ? "" : s);

/** Our leaf categories, by words in Foodinfo's subcategory, category or name (first match wins). */
const CATEGORY_RULES: [RegExp, string][] = [
  [/instant noodle|noodle/i, "instant-noodles"],
  [/\bmalt\b/i, "malt-drinks"],
  [/energy drink/i, "energy-drinks"],
  [/cocoa|chocolate drink|beverage powder|hot drink|food drink/i, "chocolate-drinks"],
  // Not foods packed in water ("Tuna chunks in water").
  [/^(?!.*\b(?:in|with) (?:spring |salted )?water\b).*\bwater\b/i, "water"],
  [/yog(?:h)?urt/i, "yoghurt-drinks"],
  [/powder(?:ed)? milk|milk powder|infant formula/i, "milk-powder"],
  [/evaporated|condensed|\bmilk\b|dairy/i, "milk"],
  [/juice|nectar|fruit drink/i, "juice-drinks"],
  [/soft drink|carbonated|soda|cola/i, "soft-drinks"],
  [/\btea\b|coffee/i, "tea-coffee"],
  [/biscuit|cookie|cracker|wafer/i, "biscuits"],
  [/cereal|cornflakes|oats/i, "breakfast-cereals"],
  [/bread/i, "bread"],
  [/seasoning|bouillon|stock cube|cube/i, "seasoning-cubes"],
  [/tomato (?:paste|puree)/i, "tomato-paste"],
  [/spread|margarine|peanut butter|jam/i, "spreads"],
  [/pasta|spaghetti|macaroni/i, "pasta"],
  [/\brice\b/i, "rice"],
  [/flour|semolina|semovita|poundo|garri|swallow/i, "flour"],
  [/\boil\b/i, "cooking-oil"],
  [/sardine|mackerel|tuna|canned fish/i, "canned-fish"],
  [/custard|\bpap\b|ogi/i, "custard"],
  [/ketchup|mayonnaise|sauce/i, "sauces"],
  [/confection|sweet|candy|chocolate|toffee|chewing gum/i, "confectionery"],
  [/crisps|chips|snack|chin ?chin|plantain|popcorn|puff/i, "snacks"],
  [/\bsugar\b/i, "sugar"],
];

/**
 * Foodinfo's published subcategories (all 54, from its docs' Categories Reference, read
 * 2026-11-19) → our leaf categories. Missing ones (e.g. "Drink", "Powder", "Snacks") are too
 * broad on their own and fall through to the word rules on the name. Keys are lower case.
 */
export const FOODINFO_SUBCATEGORY: Readonly<Record<string, string>> = {
  "beans": "uncategorised", "beans flour": "flour", "biscuit": "biscuits", "candy": "confectionery", "canned food": "uncategorised",
  "cassava": "flour", "cereals": "breakfast-cereals", "chips": "snacks", "chilli sauce": "sauces", "cooking oil": "cooking-oil",
  "cornflakes": "breakfast-cereals", "custard": "custard", "fish product": "canned-fish", "fried flour-based snacks": "snacks",
  "fruit based snacks": "snacks", "granola": "breakfast-cereals", "instant noodles": "instant-noodles", "jam": "spreads",
  "ketchup": "sauces", "mayonnaise": "sauces", "milk": "milk", "milk/milk substitutes": "milk", "noodles": "instant-noodles",
  "oats": "breakfast-cereals", "pap": "custard", "pasta": "pasta", "powdered beverage": "chocolate-drinks", "rice": "rice",
  "salad cream": "sauces", "sauce": "sauces", "seasoning": "seasoning-cubes", "soft drinks": "soft-drinks", "soy sauce": "sauces",
  "spaghetti": "pasta", "spreads": "spreads", "sugar": "sugar", "sweet": "confectionery", "sweets": "confectionery",
  "tea": "tea-coffee", "tomato-based sauces": "tomato-paste", "water": "water", "yam flour": "flour", "yogurt": "yoghurt-drinks",
};

function categoryFor(sub: string, cat: string, name: string): string {
  const exact = FOODINFO_SUBCATEGORY[sub.toLowerCase()];
  // "uncategorised" here means "we have no leaf for it": the name rules may still find one.
  if (exact && exact !== "uncategorised") return exact;
  for (const text of [sub, cat, name]) {
    if (!text) continue;
    const hit = CATEGORY_RULES.find(([re]) => re.test(text));
    if (hit) return hit[1];
  }
  return "uncategorised";
}

/** "400g" → 400 g; "1L" → 1000 ml; "50cl" → 500 ml; "6 x 330ml" → 330 ml (one unit). */
export function parseQuantity(q: string): { size: number | null; drink: boolean | null } {
  const m = /(\d+(?:[.,]\d+)?)\s*(kg|g|mg|l|cl|ml|litres?|liters?)\b/i.exec(q.replace(/\d+\s*x\s*/i, ""));
  if (!m) return { size: null, drink: null };
  const v = Number(m[1]!.replace(",", "."));
  const u = m[2]!.toLowerCase();
  if (u === "kg") return { size: v * 1000, drink: false };
  if (u === "g") return { size: v, drink: false };
  if (u === "mg") return { size: v / 1000, drink: false };
  if (u === "cl") return { size: v * 10, drink: true };
  if (u === "ml") return { size: v, drink: true };
  return { size: v * 1000, drink: true };
}

type LabelKey = "energyKcal" | "energyKj" | "fat" | "saturates" | "sugars" | "salt" | "sodium" | "carbs" | "protein" | "fibre";

/** Foodinfo nutrient name → our label field. Order matters: "saturated fat" before "fat". */
const NUTRIENTS: [RegExp, LabelKey | "energy"][] = [
  [/saturat/i, "saturates"],
  [/trans/i, "energy"], // trans fat: not a label field here; skipped below
  [/^(?:total )?fat|^lipid/i, "fat"],
  [/sugar/i, "sugars"],
  [/fib(?:re|er)/i, "fibre"],
  [/carbohydrate|^carbs?$/i, "carbs"],
  [/protein/i, "protein"],
  // "Sodium chloride" and "Sodium as salt" are salt, not sodium (× 2.5 would overstate them).
  [/^salt|sodium chloride|sodium as salt|salt equivalent/i, "salt"],
  [/sodium/i, "sodium"],
  [/energy|calori/i, "energy"],
];

type ExtraUnit = "g" | "mg" | "ug";

/**
 * The rest of the label: Foodinfo nutrient name (lower case, subscripts as digits) → our field
 * and the unit we keep it in. Order matters: B12 before B1. Compounds ("calcium
 * glycerophosphate", "CaCO3") and β-carotene are not the nutrient itself and are left out.
 */
const EXTRAS: [RegExp, ExtraNutrientKey, ExtraUnit][] = [
  [/\btrans\b/, "trans_fat_g", "g"],
  [/cholesterol/, "cholesterol_mg", "mg"],
  [/added sugar/, "added_sugars_g", "g"],
  [/^potassium$/, "potassium_mg", "mg"],
  [/^phosphorus$/, "phosphorus_mg", "mg"],
  [/^caffeine$/, "caffeine_mg", "mg"],
  [/^iron$/, "iron_mg", "mg"],
  [/^calcium$/, "calcium_mg", "mg"],
  [/folate|folic|\bb9\b/, "folate_ug", "ug"],
  [/\bb12\b|cobalamin/, "vitamin_b12_ug", "ug"],
  [/vitamin a\b|^retinol$/, "vitamin_a_ug", "ug"],
  [/vitamin d\d?\b/, "vitamin_d_ug", "ug"],
  [/vitamin e\b/, "vitamin_e_mg", "mg"],
  [/vitamin k\d?\b/, "vitamin_k_ug", "ug"],
  [/vitamin c\b|ascorbic acid/, "vitamin_c_mg", "mg"],
  [/thiamin|\bb1\b/, "thiamin_mg", "mg"],
  [/riboflavin|\bb2\b/, "riboflavin_mg", "mg"],
  [/niacin|\bb3\b/, "niacin_mg", "mg"],
  [/pantothen|\bb5\b/, "pantothenic_acid_mg", "mg"],
  [/\bb6\b|pyridoxine/, "vitamin_b6_mg", "mg"],
  [/biotin|\bb7\b/, "biotin_ug", "ug"],
  [/^magnesium$/, "magnesium_mg", "mg"],
  [/^zinc$/, "zinc_mg", "mg"],
  [/^iodine$/, "iodine_ug", "ug"],
  [/^selenium$/, "selenium_ug", "ug"],
  [/^copper$/, "copper_mg", "mg"],
  [/^manganese$/, "manganese_mg", "mg"],
];

/** International Units → the unit we keep (retinol, vitamin D3, natural vitamin E). */
const PER_IU: Partial<Record<ExtraNutrientKey, number>> = { vitamin_a_ug: 0.3, vitamin_d_ug: 0.025, vitamin_e_mg: 0.67 };

/**
 * Most a food can plausibly hold per 100 g/ml. Foodinfo's units are sometimes wrong ("Vitamin A
 * 800 g", "Vitamin B12 2 mg" for µg): a value above this is a unit mix-up and is left out.
 */
const EXTRA_MAX: Partial<Record<ExtraNutrientKey, number>> = {
  trans_fat_g: 60, cholesterol_mg: 3000, added_sugars_g: 100, potassium_mg: 10_000, phosphorus_mg: 5000, caffeine_mg: 5000,
  iron_mg: 200, calcium_mg: 5000, folate_ug: 5000, vitamin_b12_ug: 1000, vitamin_a_ug: 30_000, vitamin_d_ug: 1000, vitamin_e_mg: 1000,
  vitamin_k_ug: 5000, vitamin_c_mg: 5000, thiamin_mg: 100, riboflavin_mg: 100, niacin_mg: 500, pantothenic_acid_mg: 500,
  vitamin_b6_mg: 100, biotin_ug: 5000, magnesium_mg: 2000, zinc_mg: 200, iodine_ug: 10_000, selenium_ug: 1000, copper_mg: 50, manganese_mg: 100,
};

const SUBSCRIPTS = "₀₁₂₃₄₅₆₇₈₉";

/** A value in `target` units from Foodinfo's value and unit; null when the unit is missing or unusable ("%"). */
function extraValue(v: number, unit: string, key: ExtraNutrientKey, target: ExtraUnit): number | null {
  // "µg-RE", "mg-NE", "mg " → "ug", "mg", "mg".
  const u = unit.toLowerCase().replace(/[µμ]/g, "u").trim().replace(/[\s-].*$/, "");
  let out: number | null = null;
  if (u === "iu") out = PER_IU[key] !== undefined ? v * PER_IU[key]! : null;
  else {
    const g = u === "g" ? v : u === "mg" ? v / 1000 : u === "ug" || u === "mcg" ? v / 1_000_000 : null;
    if (g !== null) out = target === "g" ? g : target === "mg" ? g * 1000 : g * 1_000_000;
  }
  return out === null ? null : Math.round(out * 10_000) / 10_000;
}


/** Grams from a value and unit (mg → g); null for units we can't use. */
function grams(v: number, unit: string): number | null {
  const u = unit.toLowerCase().replace("µ", "u");
  if (u === "g" || u === "") return v;
  if (u === "mg") return v / 1000;
  if (u === "ug" || u === "mcg") return v / 1_000_000;
  return null;
}

function nutritionFrom(
  rows: Json[],
  drink: boolean,
): { basis: LabelBasis; servingSize: number | null; label: Record<LabelKey, number | null>; extra: ExtraNutrients } {
  const empty: Record<LabelKey, number | null> = {
    energyKcal: null, energyKj: null, fat: null, saturates: null, sugars: null, salt: null, sodium: null, carbs: null, protein: null, fibre: null,
  };
  const per100 = rows.filter((r) => /100\s*(?:g|ml)/i.test(str(r.perBasis)));
  const perServing = rows.filter((r) => /serving|portion|per\s+\d/i.test(str(r.perBasis)) && !/100\s*(?:g|ml)/i.test(str(r.perBasis)));
  const basis: LabelBasis = per100.length ? (/100\s*ml/i.test(str(per100[0]?.perBasis)) || drink ? "100ml" : "100g") : "serving";
  if (!per100.length) return { basis, servingSize: servingSizeIn(perServing), ...readRows(perServing, empty) };
  const main = readRows(per100, empty);
  // The pack's serving size is kept next to the per-100 values: the result shows the amount in
  // one serving from it, the column people read on the pack (a tester's "9.3 g sugar" was a 40 g
  // serving of a cereal with 23 g per 100 g). Not when the source's own per-serving values
  // disagree with it: then the size is wrong, and a wrong serving is worse than none.
  let servingSize = servingSizeIn(perServing) ?? servingSizeIn(per100.filter((r) => parseQuantity(str(r.servingSize)).size !== 100), false);
  if (servingSize !== null) {
    const check = columnMismatches(main.label, readRows(perServing, empty).label, servingSize);
    // Often only energy is given per serving: one value that disagrees is enough here.
    if (columnsDisagree(check) || (check.compared.length === 1 && check.mismatched.length === 1)) servingSize = null;
  }
  return { basis, servingSize, ...main };
}

/** The serving size the rows state ("70g", or "Per 30 g" as the basis); null when none is usable. */
function servingSizeIn(rows: Json[], fromBasis = true): number | null {
  for (const r of rows) {
    const size = parseQuantity(str(r.servingSize)).size ?? (fromBasis ? parseQuantity(str(r.perBasis)).size : null);
    if (size !== null && size > 0 && size <= 1000) return size;
  }
  return null;
}

/** The label values in one column's rows. */
function readRows(use: Json[], empty: Record<LabelKey, number | null>): { label: Record<LabelKey, number | null>; extra: ExtraNutrients } {
  const label = { ...empty };
  const extra: ExtraNutrients = {};
  for (const r of use) {
    const name = str(r.nutrient, 80);
    const value = num(r.value);
    const unit = str(r.unit, 10);
    if (!name || value === null || value < 0) continue;
    // Vitamins, minerals and the rest of the label, on the same basis as the main values.
    const plain = name.toLowerCase().replace(/[₀-₉]/g, (c) => String(SUBSCRIPTS.indexOf(c))).replace(/\s+/g, " ");
    const more = EXTRAS.find(([re]) => re.test(plain));
    if (more) {
      const x = extraValue(value, unit, more[1], more[2]);
      if (x !== null && extra[more[1]] === undefined) extra[more[1]] = x;
      continue;
    }
    // "Energy from fat" is not the product's energy.
    if (/from fat/i.test(name)) continue;
    const hit = NUTRIENTS.find(([re]) => re.test(name));
    // "Monounsaturated fat" isn't saturates and "Added sugars" isn't total sugars.
    if (!hit || /trans|unsaturat|added/i.test(name)) continue;
    const key = hit[1];
    if (key === "energy") {
      if (/kj/i.test(unit)) label.energyKj ??= value;
      else if (/kcal|cal/i.test(unit) || !unit) label.energyKcal ??= value;
      continue;
    }
    const g = grams(value, unit);
    if (g !== null && label[key] === null) label[key] = Math.round(g * 1000) / 1000;
  }
  return { label, extra };
}

export interface FoodinfoImport extends OffImport {
  nafdacNumber: string;
  /** NOVA group as Foodinfo states it ("Ultra-processed"…), or "". */
  nova: string;
  statesFound: string[];
}

/**
 * The product object (with nutrition, labelling, scores and nafdacDetails, as from
 * GET /products/:barcode) after decryption. Returns null when it can't be used: no valid
 * barcode, no name, or delisted (isActive false).
 */
export function mapFoodinfoProduct(raw: unknown, today = new Date()): FoodinfoImport | null {
  if (!raw || typeof raw !== "object") return null;
  const root = raw as Json;
  const p = (root.product && typeof root.product === "object" ? root.product : root) as Json;
  if (p.isActive === false) return null;
  const parsed = parseBarcode(str(p.barcode, 20));
  if (!parsed.ok) return null;
  const gtin = parsed.gtin;
  const name = str(p.productName, 200);
  if (!name) return null;
  const brand = real(str(p.brand, 200)) || real(str(p.manufacturer, 200));

  const labelling = (p.labelling ?? root.labelling ?? {}) as Json;
  const scores = (p.scores ?? root.scores ?? {}) as Json;
  const nafdac = (p.nafdacDetails ?? root.nafdacDetails ?? {}) as Json;
  const nutritionRows = (Array.isArray(p.nutrition) ? p.nutrition : Array.isArray(root.nutrition) ? root.nutrition : []).filter(
    (r): r is Json => !!r && typeof r === "object",
  );

  const quantity = parseQuantity(str(p.quantity, 40));
  const category = str(p.category, 80);
  const subcategory = str(p.subcategory, 80);
  let categoryId = categoryFor(subcategory, category, name);
  const drinkByCategory = /beverage|drink|water|juice/i.test(`${category} ${subcategory}`) && !/powder|cocoa|hot drink|beverage powder|food drink/i.test(`${subcategory} ${name}`);
  const kind: ProductKind = quantity.drink ?? drinkByCategory ? "drink" : "food";
  // Liquid milk is a drink; milk powder is food (scored per 100 g like the OFF import does).
  if (categoryId === "milk" && kind === "food" && /powder|instant|sachet/i.test(`${subcategory} ${name}`)) categoryId = "milk-powder";

  const { basis, servingSize, label, extra: extraInput } = nutritionFrom(nutritionRows, kind === "drink");
  const input: LabelInput = { kind, basis, servingSize, ...label, extra: extraInput };
  const normalised = normaliseLabel(input);
  // Unit mix-ups in the source (see EXTRA_MAX) are left out, and said so.
  let leftOut = 0;
  for (const [k, max] of Object.entries(EXTRA_MAX) as [ExtraNutrientKey, number][]) {
    const v = normalised.extra[k];
    if (typeof v === "number" && v > max) {
      delete normalised.extra[k];
      delete extraInput[k];
      leftOut++;
    }
  }

  let ingredientsText = real(str(labelling.ingredientsText, 4000));
  if (!ingredientsText && Array.isArray(labelling.ingredients))
    ingredientsText = (labelling.ingredients as unknown[]).filter((x): x is string => typeof x === "string").join(", ").slice(0, 4000);
  const allergens = real(str(labelling.allergensDeclared, 400));
  if (allergens) ingredientsText = `${ingredientsText}${ingredientsText ? ". " : ""}Allergy advice: contains ${allergens}`;

  const nafdacNumber = real(str(labelling.nafdacNumber, 40)) || real(str(nafdac.nafdacNumber, 40));
  const nova = real(str(scores.degreeOfProcessing, 40));
  const states = Array.isArray(p.statesFound) ? (p.statesFound as unknown[]).filter((x): x is string => typeof x === "string").map((s) => str(s, 40)).filter(Boolean) : [];

  const notes = [...normalised.notes, "From Foodinfo (hellofoodinfo.com); not yet checked by NutriLens."];
  if (leftOut) notes.push("Some vitamin or mineral values from Foodinfo looked like a unit mix-up and were left out. Check the pack.");
  if (nafdacNumber) notes.push(`NAFDAC registration number on the label: ${nafdacNumber}.`);
  const expiry = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(str(nafdac.expiryDate, 12));
  if (expiry) {
    const when = new Date(Date.UTC(Number(expiry[3]), Number(expiry[2]) - 1, Number(expiry[1])));
    if (when.getTime() < today.getTime()) notes.push(`The NAFDAC registry shows this registration expired on ${str(nafdac.expiryDate)}. Check the pack and the NAFDAC Greenbook.`);
  }
  if (nova) notes.push(`Foodinfo's processing grade (NOVA): ${nova}.`);
  const grade = /^[A-E]$/i.exec(real(str(scores.nutritionScore, 4)));
  if (grade) notes.push(`Foodinfo's nutrition grade: ${grade[0].toUpperCase()} (A best, E worst).`);
  const verifiedBy = real(str(p.verificationSource, 40));
  if (/^yes$/i.test(str(p.barcodeVerified, 4))) notes.push(`Foodinfo checked the barcode${verifiedBy ? ` against ${verifiedBy}` : ""}.`);
  if (states.length) notes.push(`Seen in shops in ${states.slice(0, 5).join(", ")}${states.length > 5 ? " and more" : ""}.`);
  const origin = real(str(p.countryOfOrigin, 60));
  if (origin && !/nigeria/i.test(origin)) notes.push(`Made in ${origin}.`);
  if (categoryId !== "uncategorised") notes.push("Category matched from Foodinfo's category.");

  return {
    gtin,
    name,
    brand,
    kind,
    categoryId,
    packSize: quantity.size,
    ingredientsText,
    // Foodinfo has no separate field for precautionary statements; they come inside the
    // ingredient or allergen text ("…. May contain milk") and are kept as traces (audit M8).
    mayContain: parseIngredients(ingredientsText).mayContain,
    basis,
    servingSize,
    label,
    normalised: { ...normalised, notes },
    extraInput,
    // Foodinfo's own picture of the pack: only from its asset host, which the page's CSP allows.
    imageUrl: foodinfoImageUrl(p.imageUrl),
    // As Foodinfo states them (ML recommender guide, Procedure 2): the raw subcategory is labelled
    // Nigerian category data, and the processing grade is a ranking feature.
    sourceCategory: subcategory || category || null,
    processingGrade: nova || null,
    sourceRef: "https://hellofoodinfo.com",
    // Foodinfo is a database of products sold in Nigeria (fix plan P0-01).
    facts: {
      countries: ["nigeria"],
      certifications: [],
      nafdac: nafdacNumber || null,
      manufacturer: real(str(p.manufacturer, 200)) || null,
      madeIn: origin || null,
    },
    nafdacNumber,
    nova,
    statesFound: states,
  };
}

/** The products in a list, search or filter reply, however it is wrapped. */
export function foodinfoItems(raw: unknown): unknown[] {
  return Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object"
      ? (["products", "results", "items", "data", "docs"].map((k) => (raw as Json)[k]).find(Array.isArray) as unknown[] | undefined) ?? []
      : [];
}

/**
 * Barcodes from a search or filter reply (a list of products, however it is wrapped), each with
 * the form Foodinfo files it under. That can be a 12-digit UPC ("089686130195") or a 14-digit
 * code with a leading 0, and GET /products/:barcode only answers to that exact form.
 */
export function foodinfoListedBarcodes(raw: unknown): { gtin: string; listed: string }[] {
  const list = foodinfoItems(raw);
  const out: { gtin: string; listed: string }[] = [];
  for (const x of list) {
    if (!x || typeof x !== "object") continue;
    const r = x as Json;
    if (r.isActive === false) continue;
    const listed = str(r.barcode, 20);
    const b = parseBarcode(listed);
    if (b.ok && !out.some((o) => o.gtin === b.gtin)) out.push({ gtin: b.gtin, listed: /^\d{8,14}$/.test(listed) ? listed : b.gtin });
  }
  return out;
}

/** Normalised barcodes from a search or filter reply. */
export function foodinfoBarcodes(raw: unknown): string[] {
  return foodinfoListedBarcodes(raw).map((o) => o.gtin);
}
