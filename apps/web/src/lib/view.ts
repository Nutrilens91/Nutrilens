import {
  abvFromName,
  clearImplausibleZeros,
  servingOf,
  band,
  formatNutrient,
  generalLabel,
  hasValue,
  ingredientConflicts,
  matchLabel,
  NUTRIENT_LABEL,
  NUTRIENTS,
  DEFAULT_RULES,
  type Assessment,
  type Band,
  type HealthNeeds,
  type NutrientKey,
  type Product,
  type RulesConfig,
} from "@nutrilens/rules";
import type { Tone } from "@nutrilens/ui";
import type { IngredientChip } from "./catalogue-types";
import { conflictParts } from "./ingredient-view";

export function toneForAssessment(a: Assessment): Tone {
  if (a.status === "not_suitable") return "bad";
  if (a.status === "insufficient" || a.status === "not_assessed") return "neutral";
  if (a.status === "caution") return "warn";
  const s = a.score ?? 0;
  return s >= 75 ? "good" : s >= 50 ? "warn" : "bad";
}

export function toneForGeneral(score: number | null): Tone {
  if (score === null) return "neutral";
  return score >= 75 ? "good" : score >= 50 ? "warn" : "bad";
}

const BAND_TONE: Record<Band, Tone> = { green: "good", amber: "warn", red: "bad", none: "neutral" };
const BAND_WORD: Record<Band, string> = { green: "Low", amber: "Medium", red: "High", none: "Missing" };

export interface NutritionRow {
  key: string;
  label: string;
  value: string;
  band: string;
  tone: Tone;
  guide: boolean;
}

export function nutritionRows(p: Product, rules: RulesConfig = DEFAULT_RULES): NutritionRow[] {
  return NUTRIENTS.map((n) => {
    const v = p.nutr[n];
    const b = band(v, p.kind, n, rules);
    return {
      key: n,
      label: NUTRIENT_LABEL[n],
      value: hasValue(v) ? formatNutrient(n, v) : "Not on label",
      band: BAND_WORD[b],
      tone: BAND_TONE[b],
      guide: rules.nonFsaNutrients.includes(n),
    };
  });
}

/** Typical alcohol by kind of drink, shown as "typical, not on label" (Retest 2 P2-12). */
function typicalAbv(name: string): number | null {
  const n = name.toLowerCase();
  if (/radler|shandy/.test(n)) return 2.5;
  if (/stout/.test(n)) return 7.5;
  if (/beer|lager|pilsner|ale\b/.test(n)) return 5;
  if (/wine|tempranillo|merlot|cabernet|chardonnay|sauvignon|rioja|shiraz/.test(n)) return 12.5;
  return null;
}

/** One line of the full label (fix plan P2-01…P2-13): per 100 g/ml and per serving. */
export interface LabelLine {
  key: string;
  label: string;
  /** Indented under the line above ("of which sugars"). */
  sub?: boolean;
  per100: string;
  perServing: string | null;
  /** Traffic light, for the five nutrients NutriLens rates. */
  band?: { word: string; tone: Tone };
}

const fmtNum = (v: number) => (v >= 1000 ? Math.round(v).toLocaleString("en-GB") : String(Math.round(v * 100) / 100));

/** A worked-out amount (per serving): no more digits than the label it came from can support. */
const fmtWorked = (v: number) => (v >= 100 ? Math.round(v).toLocaleString("en-GB") : v >= 10 ? String(Math.round(v * 10) / 10) : String(Math.round(v * 100) / 100));

/**
 * The full label as NutriLens holds it. Core lines always show ("Not on label" when missing);
 * the rest only when the label gives them. Per serving when a serving is known (P2-10).
 */
export function labelLines(input: Product, rules: RulesConfig = DEFAULT_RULES): { lines: LabelLine[]; serving: { size: number; label: string } | null } {
  // The table shows what the verdict used: a 0 treated as a blank is "Not on label" here too
  // (Retest 1 P0-04: Milo's table said "Salt 0 g Low").
  const p = clearImplausibleZeros(input).product;
  const serving = servingOf(p);
  const x = p.extra ?? {};
  const est = (k: string) => (p.estimated ?? []).includes(k as never);
  // Alcohol (Retest 2 P2-12): the label's value, else the name's ("5% vol"), else a typical one.
  const abv = (() => {
    if (hasValue(x.alcohol_abv ?? null)) return { value: x.alcohol_abv, estimate: false };
    const named = abvFromName(p.name);
    if (named !== null) return { value: named, estimate: false };
    const typical = p.categoryId === "alcohol" ? typicalAbv(p.name) : null;
    return { value: typical, estimate: typical !== null };
  })();
  const line = (key: string, label: string, v: number | null | undefined, unit: string, o: { sub?: boolean; always?: boolean; scale?: boolean; band?: NutrientKey; estimate?: boolean } = {}): LabelLine | null => {
    const has = hasValue(v ?? null);
    if (!has && !o.always) return null;
    const b = o.band ? band(v ?? null, p.kind, o.band, rules) : null;
    return {
      key,
      label,
      sub: o.sub,
      per100: has ? `${o.estimate ? "about " : ""}${fmtNum(v as number)} ${unit}${o.estimate ? " (typical, not on label)" : ""}` : "Not on label",
      perServing: has && serving && o.scale !== false ? `${o.estimate ? "about " : ""}${fmtWorked(((v as number) * serving.size) / 100)} ${unit}` : null,
      ...(b ? { band: { word: BAND_WORD[b], tone: BAND_TONE[b] } } : {}),
    };
  };
  // Sodium only from a salt value the verdict uses: never "Sodium 0 mg" from a blank salt.
  const sodium = !hasValue(p.nutr.salt_g) ? null : hasValue(x.sodium_mg ?? null) ? x.sodium_mg : Math.round(p.nutr.salt_g * 400);
  const lines = [
    line("energy_kcal", "Calories", p.nutr.energy_kcal, "kcal", { always: true, band: "energy_kcal" }),
    line("fat_g", "Fat", p.nutr.fat_g, "g", { always: true, band: "fat_g" }),
    line("saturates_g", "of which saturated fat", p.nutr.saturates_g, "g", { always: true, sub: true, band: "saturates_g" }),
    line("trans_fat_g", "of which trans fat", x.trans_fat_g, "g", { always: true, sub: true }),
    line("cholesterol_mg", "Cholesterol", x.cholesterol_mg, "mg", { always: true }),
    line("carbs_g", "Carbohydrate", p.carbs_g, "g", { always: true }),
    line("sugars_g", "of which sugars", p.nutr.sugars_g, "g", { always: true, sub: true, band: "sugars_g" }),
    line("added_sugars_g", "of which added sugars", x.added_sugars_g, "g", { sub: true, always: true }),
    line("fibre_g", "Fibre", p.fibre_g, "g", { always: true }),
    line("protein_g", "Protein", p.protein_g, "g", { always: true }),
    line("salt_g", "Salt", p.nutr.salt_g, "g", { always: true, band: "salt_g" }),
    line("sodium_mg", "Sodium", sodium, "mg", { always: true }),
    line("potassium_mg", "Potassium", x.potassium_mg, "mg", { always: true }),
    line("phosphorus_mg", "Phosphorus", x.phosphorus_mg, "mg"),
    line("caffeine_mg", "Caffeine", x.caffeine_mg, "mg", { estimate: est("caffeine_mg") }),
    line("alcohol_abv", "Alcohol", abv.value, "% ABV", { scale: false, always: p.categoryId === "alcohol", estimate: abv.estimate }),
    line("iron_mg", "Iron", x.iron_mg, "mg"),
    line("calcium_mg", "Calcium", x.calcium_mg, "mg"),
    line("folate_ug", "Folate", x.folate_ug, "µg"),
    // Vitamins and minerals: only when the label gives them.
    line("vitamin_a_ug", "Vitamin A", x.vitamin_a_ug, "µg"),
    line("vitamin_d_ug", "Vitamin D", x.vitamin_d_ug, "µg"),
    line("vitamin_e_mg", "Vitamin E", x.vitamin_e_mg, "mg"),
    line("vitamin_k_ug", "Vitamin K", x.vitamin_k_ug, "µg"),
    line("vitamin_c_mg", "Vitamin C", x.vitamin_c_mg, "mg"),
    line("thiamin_mg", "Thiamin (B1)", x.thiamin_mg, "mg"),
    line("riboflavin_mg", "Riboflavin (B2)", x.riboflavin_mg, "mg"),
    line("niacin_mg", "Niacin (B3)", x.niacin_mg, "mg"),
    line("pantothenic_acid_mg", "Pantothenic acid (B5)", x.pantothenic_acid_mg, "mg"),
    line("vitamin_b6_mg", "Vitamin B6", x.vitamin_b6_mg, "mg"),
    line("biotin_ug", "Biotin", x.biotin_ug, "µg"),
    line("vitamin_b12_ug", "Vitamin B12", x.vitamin_b12_ug, "µg"),
    line("magnesium_mg", "Magnesium", x.magnesium_mg, "mg"),
    line("zinc_mg", "Zinc", x.zinc_mg, "mg"),
    line("iodine_ug", "Iodine", x.iodine_ug, "µg"),
    line("selenium_ug", "Selenium", x.selenium_ug, "µg"),
    line("copper_mg", "Copper", x.copper_mg, "mg"),
    line("manganese_mg", "Manganese", x.manganese_mg, "mg"),
  ].filter((l): l is LabelLine => l !== null);
  return { lines, serving };
}

/**
 * The oils and fats in the ingredients, by type (fix plan P2-14: the first thing heart and
 * cholesterol patients ask). Most specific first, so "palm kernel oil" isn't also "palm oil".
 */
const OIL_TYPES: readonly [RegExp, string][] = [
  [/partially hydrogenated(?: vegetable (?:oil|fat)s?)?|vanaspati/i, "partially hydrogenated oil (trans fat)"],
  // One fat, not "hydrogenated fat" and "vegetable oil" as well.
  [/\bhydrogenated vegetable (?:oil|fat)s?/i, "hydrogenated vegetable oil"],
  [/\bhydrogenated\b|shortening/i, "hydrogenated fat"],
  [/palm kernel/i, "palm kernel oil"],
  [/palm olein|palm oil|palm fat|\bpalm\b/i, "palm oil"],
  [/coconut oil|coconut fat/i, "coconut oil"],
  [/groundnut oil|peanut oil|arachis/i, "groundnut oil"],
  [/soya? ?bean oil|soy oil|soya oil/i, "soybean oil"],
  [/sunflower/i, "sunflower oil"],
  [/olive oil/i, "olive oil"],
  [/canola|rapeseed/i, "rapeseed (canola) oil"],
  [/cottonseed/i, "cottonseed oil"],
  [/butter oil|\bbutter\b|\bghee\b/i, "butter or ghee"],
  [/vegetable oil|vegetable fat/i, "vegetable oil (type not stated)"],
];

export function oilTypes(p: Pick<Product, "ingredients">): string[] {
  const text = p.ingredients.join(", ").replace(/cocoa butter|shea butter|peanut butter|nut butter/gi, " ");
  const found: string[] = [];
  let rest = text;
  for (const [re, label] of OIL_TYPES) {
    if (!re.test(rest)) continue;
    found.push(label);
    rest = rest.replace(new RegExp(re.source, "gi"), " ");
  }
  return found;
}

export function ingredientChips(p: Product, needs: HealthNeeds, rules: RulesConfig = DEFAULT_RULES): IngredientChip[] {
  return p.ingredients.map((name) => (ingredientConflicts(name, needs, rules) ? { name, conflict: true, parts: conflictParts(name, needs, rules) } : { name, conflict: false }));
}

export { matchLabel, generalLabel };
