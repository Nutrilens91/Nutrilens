/**
 * Foodinfo (hellofoodinfo.com) → NutriLens mapping. Pure (no I/O) so it can be unit-tested.
 *
 * Foodinfo is a Nigerian food database with label data, NAFDAC registry details and a NOVA
 * processing grade. Its data is used under a commercial licence (see foodinfo.ts): products are
 * stored "unverified" with Foodinfo attribution, and staff verify them like any import.
 *
 * Field reference: https://hellofoodinfo.com/docs/response-schema (read 2026-11-19).
 */
import { normaliseLabel, parseBarcode, parseIngredients, type LabelBasis, type LabelInput, type ProductKind } from "@nutrilens/rules";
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
  [/^salt/i, "salt"],
  [/sodium/i, "sodium"],
  [/energy|calori/i, "energy"],
];

/** Grams from a value and unit (mg → g); null for units we can't use. */
function grams(v: number, unit: string): number | null {
  const u = unit.toLowerCase().replace("µ", "u");
  if (u === "g" || u === "") return v;
  if (u === "mg") return v / 1000;
  if (u === "ug" || u === "mcg") return v / 1_000_000;
  return null;
}

function nutritionFrom(rows: Json[], drink: boolean): { basis: LabelBasis; servingSize: number | null; label: Record<LabelKey, number | null> } {
  const empty: Record<LabelKey, number | null> = {
    energyKcal: null, energyKj: null, fat: null, saturates: null, sugars: null, salt: null, sodium: null, carbs: null, protein: null, fibre: null,
  };
  const per100 = rows.filter((r) => /100\s*(?:g|ml)/i.test(str(r.perBasis)));
  const perServing = rows.filter((r) => /serving|portion|per\s+\d/i.test(str(r.perBasis)) && !/100\s*(?:g|ml)/i.test(str(r.perBasis)));
  const use = per100.length ? per100 : perServing;
  const basis: LabelBasis = per100.length ? (/100\s*ml/i.test(str(per100[0]?.perBasis)) || drink ? "100ml" : "100g") : "serving";
  const servingSize = per100.length ? null : parseQuantity(str(use[0]?.servingSize)).size;
  const label = { ...empty };
  for (const r of use) {
    const name = str(r.nutrient, 80);
    const value = num(r.value);
    const unit = str(r.unit, 10);
    if (!name || value === null || value < 0) continue;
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
  return { basis, servingSize, label };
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

  const { basis, servingSize, label } = nutritionFrom(nutritionRows, kind === "drink");
  const input: LabelInput = { kind, basis, servingSize, ...label };
  const normalised = normaliseLabel(input);

  let ingredientsText = real(str(labelling.ingredientsText, 4000));
  if (!ingredientsText && Array.isArray(labelling.ingredients))
    ingredientsText = (labelling.ingredients as unknown[]).filter((x): x is string => typeof x === "string").join(", ").slice(0, 4000);
  const allergens = real(str(labelling.allergensDeclared, 400));
  if (allergens) ingredientsText = `${ingredientsText}${ingredientsText ? ". " : ""}Allergy advice: contains ${allergens}`;

  const nafdacNumber = real(str(labelling.nafdacNumber, 40)) || real(str(nafdac.nafdacNumber, 40));
  const nova = real(str(scores.degreeOfProcessing, 40));
  const states = Array.isArray(p.statesFound) ? (p.statesFound as unknown[]).filter((x): x is string => typeof x === "string").map((s) => str(s, 40)).filter(Boolean) : [];

  const notes = [...normalised.notes, "From Foodinfo (hellofoodinfo.com); not yet checked by NutriLens."];
  if (nafdacNumber) notes.push(`NAFDAC registration number on the label: ${nafdacNumber}.`);
  const expiry = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(str(nafdac.expiryDate, 12));
  if (expiry) {
    const when = new Date(Date.UTC(Number(expiry[3]), Number(expiry[2]) - 1, Number(expiry[1])));
    if (when.getTime() < today.getTime()) notes.push(`The NAFDAC registry shows this registration expired on ${str(nafdac.expiryDate)}. Check the pack and the NAFDAC Greenbook.`);
  }
  if (nova) notes.push(`Foodinfo's processing grade (NOVA): ${nova}.`);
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

/** Barcodes from a search or filter reply (a list of products, however it is wrapped). */
export function foodinfoBarcodes(raw: unknown): string[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object"
      ? (["products", "results", "items", "data", "docs"].map((k) => (raw as Json)[k]).find(Array.isArray) as unknown[] | undefined) ?? []
      : [];
  const out: string[] = [];
  for (const x of list) {
    if (!x || typeof x !== "object") continue;
    const r = x as Json;
    if (r.isActive === false) continue;
    const b = parseBarcode(str(r.barcode, 20));
    if (b.ok && !out.includes(b.gtin)) out.push(b.gtin);
  }
  return out;
}
