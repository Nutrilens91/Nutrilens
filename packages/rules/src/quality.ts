import { matchText } from "./ingredients";
import { findTerms } from "./lexicon";
import type { NutrientKey, Product, TrustLevel } from "./types";

/**
 * Data quality before any verdict (rules 2026.11.25, fix plan Phase 0).
 *
 * A wrong "Good match" is worse than no answer, so three things are settled before scoring:
 *
 * 1. Origin (P0-01). A record is the product sold in Nigeria only with proof: a Nigerian GS1
 *    barcode (prefix 615), a NAFDAC registration number, or a Nigerian source (a product
 *    NutriLens staff checked against a pack bought here, or Foodinfo's Nigerian database).
 *    Anything else may be another country's recipe (a Fanta record from Europe is sweetened with
 *    acesulfame K and sucralose; the Nigerian one isn't), so it is "Check the pack", never a pass.
 *
 * 2. Zeros (P0-04). Imported records often hold 0 where the label was left blank. A 0 that is
 *    implausible for the category (salt in a chocolate drink powder, sugar in a malt drink) is
 *    treated as "Not on label": it can't make a product look Low. A salt of 0 next to a sodium
 *    value above 0 is a blank too: salt is worked out from sodium. Staff-checked records keep
 *    their zeros: someone read them off the pack.
 *
 * 3. Plausibility (P0-05). Values that can't be right (sugar above carbohydrate, a "less sugar"
 *    drink with more sugar than the regular one, salt far above anything in its category) make
 *    the record "Data under review": no match score, never an option, until staff look at it.
 *
 * Pure: the web layer passes what it knows (barcode, NAFDAC number, source, siblings).
 */

/** Nigeria's GS1 prefix. */
export const NIGERIA_GS1_PREFIX = "615";

/** NAFDAC registration numbers: "A1-0123", "01-1234", "A7-1234L", "B4-1234". */
const NAFDAC = /^(?:[A-Z][0-9]|[0-9]{2})-?[0-9]{3,6}[A-Z]?$/i;

export function isNafdacNumber(v: string | null | undefined): boolean {
  return typeof v === "string" && NAFDAC.test(v.trim().replace(/\s+/g, ""));
}

export function hasNigerianBarcode(barcode: string | null | undefined): boolean {
  if (!barcode) return false;
  // GTIN-14 and GTIN-13 both carry the GS1 prefix after any leading zero padding.
  const b = barcode.replace(/^0+(?=\d{13}$)/, "");
  return b.length === 13 && b.startsWith(NIGERIA_GS1_PREFIX);
}

export interface OriginInput {
  barcode?: string | null;
  nafdac?: string | null;
  /** Where the record came from. */
  source?: "nutrilens" | "off" | "foodinfo" | "submission" | string;
  trust?: TrustLevel;
}

/** "nigeria" with proof of Nigerian sale, otherwise "unconfirmed" (P0-01). */
export function originOf(o: OriginInput): "nigeria" | "unconfirmed" {
  if (hasNigerianBarcode(o.barcode)) return "nigeria";
  if (isNafdacNumber(o.nafdac)) return "nigeria";
  // A pack staff checked here, or Foodinfo's Nigerian label database.
  if (o.trust === "pack_checked" || o.source === "foodinfo") return "nigeria";
  return "unconfirmed";
}

export const ORIGIN_WARNING =
  "This may not be the Nigerian recipe: the record has no Nigerian barcode (615…) or NAFDAC number, so it may describe the same product sold in another country. Check the pack.";

// ---------------------------------------------------------------- zeros

/** Nutrients that can't really be 0 in a category: a 0 there was a blank on the import. */
const NOT_ZERO: Readonly<Record<string, readonly NutrientKey[]>> = {
  "chocolate-drinks": ["salt_g", "sugars_g", "fat_g", "energy_kcal"],
  "malt-drinks": ["sugars_g", "energy_kcal"],
  "milk-powder": ["salt_g", "sugars_g", "fat_g", "energy_kcal"],
  milk: ["sugars_g", "energy_kcal"],
  biscuits: ["salt_g", "sugars_g", "fat_g", "energy_kcal"],
  bread: ["salt_g", "energy_kcal"],
  "breakfast-cereals": ["salt_g", "energy_kcal"],
  snacks: ["salt_g", "fat_g", "energy_kcal"],
  "seasoning-cubes": ["salt_g"],
  "instant-noodles": ["salt_g", "fat_g", "energy_kcal"],
  "tomato-paste": ["sugars_g", "energy_kcal"],
  spreads: ["fat_g", "energy_kcal"],
  sauces: ["salt_g", "energy_kcal"],
  "canned-fish": ["salt_g", "fat_g", "energy_kcal"],
  "cakes-pastries": ["sugars_g", "fat_g", "energy_kcal"],
  cheese: ["salt_g", "fat_g", "energy_kcal"],
  yoghurt: ["sugars_g", "energy_kcal"],
  "yoghurt-drinks": ["sugars_g", "energy_kcal"],
  "juice-drinks": ["sugars_g", "energy_kcal"],
  confectionery: ["sugars_g", "energy_kcal"],
  custard: ["energy_kcal"],
  "cooking-oil": ["fat_g", "energy_kcal"],
  flour: ["energy_kcal"],
  rice: ["energy_kcal"],
  pasta: ["energy_kcal"],
};

/** Fat per 100 g/ml from which 0 g of saturated fat is a blank, not a value. */
const SATURATES_ZERO_MIN_FAT = 5;

/** Names that say the sugar is gone, so 0 sugar is expected. */
const NO_SUGAR_NAME = /\b(?:zero|diet|sugar[- ]?free|no sugar|no added sugar|unsweetened|light|lite)\b/i;

const NUTRIENT_WORD: Record<NutrientKey, string> = {
  energy_kcal: "Calories",
  fat_g: "Fat",
  saturates_g: "Saturated fat",
  sugars_g: "Sugar",
  salt_g: "Salt",
};

export function trustOf(p: Pick<Product, "trust" | "verified">): TrustLevel {
  return p.trust ?? (p.verified ? "pack_checked" : "community");
}

export interface ZeroFix {
  product: Product;
  /** Shown with the result: what was treated as missing, and why. */
  notes: string[];
  /** Nutrients now treated as missing. */
  cleared: NutrientKey[];
}

/**
 * Treats implausible zeros on imported records as "Not on label" (P0-04), and works salt out of
 * sodium when salt is 0 but sodium isn't.
 */
/**
 * Retest 4 (2026-11-27): the "Did you eat this?" box passes only the pack size and nutrients, and
 * reading the missing category name crashed every result page for a food recorded at 0 kcal.
 */
export function clearImplausibleZeros(p: Product): ZeroFix {
  if (trustOf(p) === "pack_checked") return { product: p, notes: [], cleared: [] };
  const nutr = { ...p.nutr };
  const notes: string[] = [];
  const cleared: NutrientKey[] = [];
  let extra = p.extra;
  const sodiumMg = p.extra?.sodium_mg;
  if (nutr.salt_g === 0 && typeof sodiumMg === "number" && sodiumMg > 0) {
    nutr.salt_g = Math.round(((sodiumMg * 2.5) / 1000) * 100) / 100;
    notes.push(`Salt was recorded as 0 but sodium as ${sodiumMg} mg, so salt is worked out from sodium (× 2.5).`);
  }
  const rule = NOT_ZERO[p.categoryId] ?? (p.kind === "drink" ? [] : ["energy_kcal"]);
  for (const n of rule) {
    if (nutr[n] !== 0) continue;
    if (n === "sugars_g" && NO_SUGAR_NAME.test(p.name ?? "")) continue;
    nutr[n] = null;
    cleared.push(n);
  }
  // Every fat has some saturated fat (audit of 2026-12-04: chin chin with 24 g of fat, margarine
  // as its second ingredient and 0 g of saturates scored full marks for saturated fat).
  const fat = nutr.fat_g;
  let saturatesBlank = false;
  if (nutr.saturates_g === 0 && typeof fat === "number" && fat >= SATURATES_ZERO_MIN_FAT) {
    nutr.saturates_g = null;
    saturatesBlank = true;
    notes.push(`Saturated fat is recorded as 0 next to ${fat} g of fat, which can't be right: every fat has some. Treated as not on the label.`);
  }
  // Sodium worked out from a blank salt is blank too (Retest 1 P0-04: "Sodium 0 mg").
  if (cleared.includes("salt_g") && extra?.sodium_mg === 0) extra = { ...extra, sodium_mg: null };
  if (cleared.length) {
    const names = cleared.map((n) => NUTRIENT_WORD[n].toLowerCase());
    notes.push(
      `${capital(joinWords(names))} ${cleared.length === 1 ? "is" : "are"} recorded as 0, which is unlikely for ${(p.categoryName ?? "").toLowerCase() || "this kind of product"}: probably a blank on the label import. Treated as not on the label.`,
    );
  }
  return { product: cleared.length || notes.length ? { ...p, nutr, extra } : p, notes, cleared: saturatesBlank ? [...cleared, "saturates_g"] : cleared };
}

// ---------------------------------------------------------------- plausibility

/** Highest believable value per 100 g/ml in a category (salt, sugar). Beyond it the record is wrong. */
const MAX_PER_100: Readonly<Record<string, Partial<Record<NutrientKey, number>>>> = {
  "chocolate-drinks": { salt_g: 2.5 },
  "malt-drinks": { salt_g: 0.5, sugars_g: 20 },
  "soft-drinks": { salt_g: 0.5, sugars_g: 16 },
  "energy-drinks": { salt_g: 0.75, sugars_g: 16 },
  "juice-drinks": { salt_g: 0.5, sugars_g: 18 },
  "yoghurt-drinks": { salt_g: 0.75, sugars_g: 20 },
  water: { salt_g: 0.5 },
  milk: { salt_g: 1 },
  "milk-powder": { salt_g: 3 },
  "instant-noodles": { salt_g: 10 },
  biscuits: { salt_g: 3.5 },
  bread: { salt_g: 3 },
  "breakfast-cereals": { salt_g: 3 },
  "tomato-paste": { salt_g: 10 },
  // 5, not 4: two pack labels of Golden Penny Spread read 1.87 g sodium per 100 g, 4.68 g salt (2026-12-24).
  spreads: { salt_g: 5 },
  "seasoning-cubes": { salt_g: 75 },
};

/**
 * Lowest believable value per 100 g in a category. Re-audit of 2026-12-10: a Maggi cube recorded
 * at 0.8 g salt per 100 g, with salt as its first ingredient, was rated Good. Stock cubes are
 * about half salt (45 to 60 g per 100 g); 30 leaves room for reduced-salt cubes. A record at
 * 21 g (the sodium figure entered as salt) made a Maggi cube "Good 90".
 */
const MIN_PER_100: Readonly<Record<string, Partial<Record<NutrientKey, number>>>> = {
  "seasoning-cubes": { salt_g: 30 },
};

/**
 * Believable calories and carbohydrate per 100 g, and the largest believable serving, per
 * category (Retest 1 N3: corn flakes at 185 kcal with a 200 g serving were rated Good match 90%).
 */
const KCAL_RANGE: Readonly<Record<string, readonly [number, number]>> = {
  "breakfast-cereals": [300, 480],
  biscuits: [330, 560],
  bread: [200, 340],
  "instant-noodles": [330, 540],
  pasta: [320, 400],
  rice: [320, 390],
  flour: [300, 420],
  "cooking-oil": [800, 900],
  sugar: [370, 405],
  // From 340: skimmed milk powder has about 355 kcal (Arla Dano Slim, the maker's panel, 2026-12-24).
  "milk-powder": [340, 560],
  snacks: [350, 600],
  confectionery: [300, 600],
  "soft-drinks": [0, 70],
  "juice-drinks": [0, 75],
  "energy-drinks": [0, 75],
  "malt-drinks": [0, 90],
};
const CHOCOLATE_POWDER_KCAL: readonly [number, number] = [300, 560];
const CARB_RANGE:Readonly<Record<string, readonly [number, number]>> = {
  "breakfast-cereals": [45, 92],
  "instant-noodles": [40, 75],
  pasta: [60, 82],
  rice: [70, 88],
  flour: [55, 90],
  sugar: [95, 101],
};
const SERVING_MAX: Readonly<Record<string, number>> = {
  "breakfast-cereals": 60,
  biscuits: 60,
  snacks: 100,
  confectionery: 60,
  "seasoning-cubes": 15,
  spreads: 40,
  sugar: 20,
  "milk-powder": 60,
  "chocolate-drinks": 60,
};

const SUGAR_WORDS = ["sugar", "cane sugar", "brown sugar", "sucrose", "glucose", "glucose syrup", "glucose-fructose syrup", "high fructose corn syrup", "corn syrup", "dextrose", "invert sugar", "honey", "fructose"];
const SUGAR_EXCLUSIONS = ["sugar free", "sugar-free", "no added sugar", "sugar alcohol", "sugar alcohols"];

/** An ingredient that is salt itself ("Salt", "Iodised salt (55%)", "Sea salt"), not "salted butter". */
const SALT_FIRST = /^\s*(?:(?:iodi[sz]ed|sea|table|refined|cooking|rock)\s+)?salt\b(?!\s*(?:substitute|free))/i;
const REDUCED_SUGAR = /\b(?:less|reduced|lower|low)[- ]sugar\b|\bhalf[- ]sugar\b/i;
const ZERO_SUGAR = /\b(?:zero(?: sugar)?|diet|sugar[- ]?free|no sugar)\b/i;

/** Where sugar stands among the first three ingredients (1 to 3), or 0 when it isn't there. */
export function leadingSugar(ingredients: readonly string[]): number {
  return ingredients.slice(0, 3).findIndex((i) => findTerms(matchText([i]), SUGAR_WORDS, SUGAR_EXCLUSIONS).length > 0) + 1;
}

/** Where salt itself stands among the first three ingredients (1 to 3), or 0 when it isn't there. */
export function leadingSalt(ingredients: readonly string[]): number {
  return ingredients.slice(0, 3).findIndex((i) => SALT_FIRST.test(i)) + 1;
}

export interface Sibling {
  name: string;
  brand: string;
  categoryId: string;
  sugars_g: number | null;
}

const num = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * Values that can't be right (P0-05). `siblings`: other products in the same category, used to
 * check a "less sugar" product against the regular version of the same brand.
 */
export function plausibilityIssues(p: Product, siblings: readonly Sibling[] = []): string[] {
  const issues: string[] = [];
  const unit = p.kind === "drink" ? "ml" : "g";
  const { sugars_g: sugar, fat_g: fat, saturates_g: sat, salt_g: salt, energy_kcal: kcal } = p.nutr;
  for (const [k, v] of Object.entries({ ...p.nutr, carbs_g: p.carbs_g, protein_g: p.protein_g, fibre_g: p.fibre_g })) {
    if (k !== "energy_kcal" && num(v) && v > 100) issues.push(`${k.replace(/_g$/, "")} is more than 100 g per 100 ${unit}.`);
  }
  if (num(sugar) && num(p.carbs_g) && sugar > p.carbs_g + 0.5) issues.push(`Sugar (${sugar} g) is higher than total carbohydrate (${p.carbs_g} g).`);
  // Sugar near the top of the list means there is sugar (Retest 2 R1: Smoov said 0 g sugar with
  // sugar as its first ingredient, and was offered to diabetics as "100% less sugar").
  if (num(sugar) && sugar < 0.5) {
    const top = p.ingredients.slice(0, 3).findIndex((i) => findTerms(matchText([i]), SUGAR_WORDS, SUGAR_EXCLUSIONS).length > 0);
    if (top >= 0) issues.push(`The record says ${sugar} g sugar per 100 ${unit}, but sugar is ingredient number ${top + 1}: that can't be right.`);
  }
  // The same for salt, in any category. Only the first ingredient: the largest by weight can't
  // be under 1 g per 100 g, while "Peanuts, salt" at 0.8 g is a real label.
  if (num(salt) && salt < 1 && SALT_FIRST.test(p.ingredients[0] ?? ""))
    issues.push(`The record says ${salt} g salt per 100 ${unit}, but salt is the first ingredient: that can't be right.`);
  if (num(sat) && num(fat) && sat > fat + 0.1) issues.push(`Saturated fat (${sat} g) is higher than total fat (${fat} g).`);
  if (num(kcal) && kcal > 900) issues.push(`Calories (${kcal}) are above 900 per 100 ${unit}, more than pure fat.`);
  // A powder or concentrate recorded as a ready-to-drink drink ("Milo" at 52.7 g sugar per 100 ml).
  if (p.kind === "drink" && ((num(sugar) && sugar > 30) || (num(kcal) && kcal > 250)))
    issues.push(`Values look like a powder or concentrate (${num(sugar) ? `${sugar} g sugar` : `${kcal} kcal`} per 100 ml), but it is recorded as a ready-to-drink drink.`);
  const mass = [fat, p.carbs_g, p.protein_g, salt].reduce<number>((t, v) => t + (num(v) ? v : 0), 0);
  if (p.kind === "food" && mass > 105) issues.push(`Fat, carbohydrate, protein and salt add up to ${Math.round(mass)} g per 100 g.`);
  // Chocolate drink powders (food) only: the category also holds ready-to-drink ones. An
  // "as prepared" panel (47 kcal) among powders (about 400) made a hot chocolate the top option
  // for every Milo and Bournvita, with "89% less sugar" (audit of 2026-12-04).
  const kr = p.categoryId === "chocolate-drinks" ? (p.kind === "food" ? CHOCOLATE_POWDER_KCAL : undefined) : KCAL_RANGE[p.categoryId];
  if (kr &&num(kcal) && (kcal < kr[0] || kcal > kr[1])) {
    // Far too low usually means one serving's values were stored as per 100 g (fix list
    // 2026-11-28 P1-6: Kellogg's Corn Flakes at 185 kcal and 42.2 g carbohydrate, 200 g serving).
    const perServing = kr[0] > 0 && kcal < kr[0] * 0.75;
    issues.push(
      `Calories (${kcal} kcal per 100 ${unit}) are outside what ${p.categoryName.toLowerCase() || "this kind of product"} has (about ${kr[0]}–${kr[1]}).${perServing ? ` The values may be for one serving${num(p.servingSize) ? ` (${p.servingSize} ${unit})` : ""}, stored as per 100 ${unit}.` : ""}`,
    );
  }
  const cr = CARB_RANGE[p.categoryId];
  if (cr && num(p.carbs_g) && (p.carbs_g < cr[0] || p.carbs_g > cr[1]))
    issues.push(`Carbohydrate (${p.carbs_g} g per 100 ${unit}) is outside what ${p.categoryName.toLowerCase() || "this kind of product"} has (about ${cr[0]}–${cr[1]} g).`);
  const sm = SERVING_MAX[p.categoryId];
  if (sm && num(p.servingSize) && p.servingSize > sm)
    issues.push(`A serving of ${p.servingSize} ${unit} is more than anyone eats of ${p.categoryName.toLowerCase() || "this"} at once (usually ${sm} ${unit} or less).`);
  const max = MAX_PER_100[p.categoryId];
  if (max) {
    for (const [n, limit] of Object.entries(max) as [NutrientKey, number][]) {
      const v = p.nutr[n];
      if (num(v) && v > limit)
        issues.push(`${NUTRIENT_WORD[n]} (${v} g per 100 ${unit}) is far above anything sold as ${p.categoryName.toLowerCase() || "this kind of product"} (up to about ${limit} g).`);
    }
  }
  const min = MIN_PER_100[p.categoryId];
  if (min) {
    for (const [n, limit] of Object.entries(min) as [NutrientKey, number][]) {
      const v = p.nutr[n];
      if (num(v) && v < limit)
        issues.push(`${NUTRIENT_WORD[n]} (${v} g per 100 ${unit}) is far below anything sold as ${p.categoryName.toLowerCase() || "this kind of product"} (at least about ${limit} g).`);
    }
  }
  // "Less sugar" and "zero" products must have less sugar than that.
  if (num(sugar) && ZERO_SUGAR.test(p.name) && sugar > (p.kind === "drink" ? 0.5 : 0.5) && !/\bno added sugar\b/i.test(p.name))
    issues.push(`It is sold as sugar-free or "zero", but the record says ${sugar} g sugar per 100 ${unit}.`);
  if (num(sugar) && REDUCED_SUGAR.test(p.name)) {
    const high = p.kind === "drink" ? 11.25 : 22.5;
    const regular = siblings.find(
      (s) => s.categoryId === p.categoryId && sameBrand(s.brand, p.brand) && !REDUCED_SUGAR.test(s.name) && !ZERO_SUGAR.test(s.name) && num(s.sugars_g),
    );
    if (regular && num(regular.sugars_g) && sugar >= regular.sugars_g)
      issues.push(`It is sold as "less sugar", but the record says ${sugar} g sugar per 100 ${unit}, no less than ${regular.name} (${regular.sugars_g} g).`);
    else if (!regular && !siblings.length && sugar > high) issues.push(`It is sold as "less sugar", but the record says ${sugar} g sugar per 100 ${unit}, which is high.`);
  }
  return issues;
}

function sameBrand(a: string, b: string): boolean {
  const f = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
  return !!f(a) && f(a) === f(b);
}

export const UNDER_REVIEW_TEXT = "Data under review: some values on this record can't be right, so it isn't rated until NutriLens staff check them against the pack.";

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
function joinWords(ws: string[]): string {
  return ws.length <= 1 ? (ws[0] ?? "") : `${ws.slice(0, -1).join(", ")} and ${ws[ws.length - 1]}`;
}
