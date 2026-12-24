import type { ExtraNutrients, Nutrients, ProductKind } from "./types";
import { EXTRA_NUTRIENTS } from "./types";

/**
 * Label normalisation (loopholes H13, H14) and plausibility checks.
 *
 * Labels arrive in many shapes: kJ only, sodium instead of salt, values per serving only, drinks
 * labelled per 100 g. Everything is converted to per 100 g (food) or per 100 ml (drink) before
 * scoring. If values are per serving and the serving size is unknown, nothing is scored.
 */

export type LabelBasis = "100g" | "100ml" | "serving";

export interface LabelInput {
  kind: ProductKind;
  basis: LabelBasis;
  /** g (food) or ml (drink); required when basis is "serving". */
  servingSize?: number | null;
  energyKcal?: number | null;
  energyKj?: number | null;
  fat?: number | null;
  saturates?: number | null;
  sugars?: number | null;
  salt?: number | null;
  /** Sodium in g. Used only when salt is missing: salt = sodium × 2.5. */
  sodium?: number | null;
  carbs?: number | null;
  protein?: number | null;
  /** Dietary fibre in g. Not used for bands; adds a bonus (signals.ts). */
  fibre?: number | null;
  /** The rest of the label on the same basis (fix plan P2): sodium_mg, trans_fat_g… */
  extra?: ExtraNutrients;
}

export interface NormalisedLabel {
  nutr: Nutrients;
  carbs_g: number | null;
  protein_g: number | null;
  fibre_g: number | null;
  /** The rest of the label per 100 g/ml. ABV is a percentage and isn't scaled. */
  extra: ExtraNutrients;
  /** The label is per 100 g but the product is a drink: treated as per 100 ml (P1-08). */
  unitGuessed: boolean;
  /** Shown to the reader, e.g. "Calories converted from kJ". */
  notes: string[];
  /** Implausible values a reviewer must look at; non-empty blocks verification. */
  problems: string[];
}

export const KJ_PER_KCAL = 4.184;
export const SALT_PER_SODIUM = 2.5;

const num = (v: number | null | undefined): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const r2 = (v: number) => Math.round(v * 100) / 100;

export function normaliseLabel(input: LabelInput): NormalisedLabel {
  const notes: string[] = [];
  const problems: string[] = [];
  const unit = input.kind === "drink" ? "ml" : "g";

  let kcal = num(input.energyKcal);
  const kj = num(input.energyKj);
  if (kcal === null && kj !== null) {
    kcal = kj / KJ_PER_KCAL;
    notes.push("Calories converted from kJ.");
  }
  let salt = num(input.salt);
  const sodium = num(input.sodium);
  if (salt === null && sodium !== null) {
    salt = sodium * SALT_PER_SODIUM;
    notes.push("Salt calculated from sodium (× 2.5).");
  } else if (salt === 0 && sodium !== null && sodium > 0) {
    // A blank salt imported as 0 next to a real sodium value (fix plan P0-04: Milo showed 0 g).
    salt = sodium * SALT_PER_SODIUM;
    notes.push("Salt was recorded as 0 but sodium wasn't, so salt is calculated from sodium (× 2.5).");
  }

  const raw = {
    energy_kcal: kcal,
    fat_g: num(input.fat),
    saturates_g: num(input.saturates),
    sugars_g: num(input.sugars),
    salt_g: salt,
    carbs: num(input.carbs),
    protein: num(input.protein),
    fibre: num(input.fibre),
  };

  for (const [k, v] of Object.entries(raw)) if (v !== null && v < 0) problems.push(`${k} is negative.`);

  let factor = 1;
  if (input.basis === "serving") {
    const size = num(input.servingSize);
    if (size === null || size <= 0) {
      notes.push("Values are per serving and the serving size is unknown, so they can't be scored.");
      return { nutr: emptyNutr(), carbs_g: null, protein_g: null, fibre_g: null, extra: {}, unitGuessed: false, notes, problems };
    }
    factor = 100 / size;
    notes.push(`Converted from per serving (${size} ${unit}) to per 100 ${unit}.`);
  } else if (input.kind === "drink" && input.basis === "100g") {
    // H14: close enough for water-based drinks; flagged so a reviewer can check dense drinks.
    notes.push("Label gives values per 100 g; treated as per 100 ml. NutriLens staff haven't confirmed the unit yet.");
  } else if (input.kind === "food" && input.basis === "100ml") {
    notes.push("Label gives values per 100 ml; treated as per 100 g.");
  }

  const scale = (v: number | null) => (v === null ? null : r2(v * factor));
  const nutr: Nutrients = {
    energy_kcal: raw.energy_kcal === null ? null : Math.round(raw.energy_kcal * factor),
    fat_g: scale(raw.fat_g),
    saturates_g: scale(raw.saturates_g),
    sugars_g: scale(raw.sugars_g),
    salt_g: scale(raw.salt_g),
  };
  const carbs_g = scale(raw.carbs);
  const protein_g = scale(raw.protein);
  const fibre_g = scale(raw.fibre);
  const extra: ExtraNutrients = {};
  for (const k of EXTRA_NUTRIENTS) {
    const v = num(input.extra?.[k]);
    if (v === null) continue;
    if (v < 0) problems.push(`${k} is negative.`);
    else extra[k] = k === "alcohol_abv" ? v : r2(v * factor);
  }
  // Sodium in mg sits next to salt in g (P2-04): one from the other when only one is given.
  if (extra.sodium_mg === undefined && nutr.salt_g !== null) extra.sodium_mg = Math.round((nutr.salt_g / SALT_PER_SODIUM) * 1000);

  // Plausibility (loophole D2, first pass): these catch unit mix-ups (mg as g, per pack as per 100).
  if (nutr.saturates_g !== null && nutr.fat_g !== null && nutr.saturates_g > nutr.fat_g + 0.05)
    problems.push("Saturated fat is higher than total fat.");
  if (nutr.sugars_g !== null && carbs_g !== null && nutr.sugars_g > carbs_g + 0.05)
    problems.push("Sugars are higher than total carbohydrate.");
  if (fibre_g !== null && fibre_g > 100) problems.push("Fibre is more than 100 g.");
  const mass = [nutr.fat_g, carbs_g, protein_g, nutr.salt_g].reduce<number>((t, v) => t + (v ?? 0), 0);
  if (mass > 101) problems.push(`Fat, carbohydrate, protein and salt add up to ${r2(mass)} g per 100 ${unit}.`);
  if (nutr.energy_kcal !== null && nutr.energy_kcal > 900) problems.push("Calories above 900 per 100 (pure fat is about 900).");
  if (nutr.energy_kcal !== null && nutr.fat_g !== null && carbs_g !== null && protein_g !== null) {
    const est = 9 * nutr.fat_g + 4 * carbs_g + 4 * protein_g;
    const tol = Math.max(40, est * 0.3);
    if (Math.abs(est - nutr.energy_kcal) > tol)
      problems.push(`Calories (${nutr.energy_kcal}) don't match fat, carbohydrate and protein (about ${Math.round(est)}).`);
  }

  return { nutr, carbs_g, protein_g, fibre_g, extra, unitGuessed: input.kind === "drink" && input.basis === "100g", notes, problems };
}

/** The label fields a pack prints in both columns (per 100 g/ml and per serving). */
export const COLUMN_FIELDS = ["energyKcal", "energyKj", "fat", "saturates", "sugars", "salt", "sodium", "carbs", "protein", "fibre"] as const;
export type ColumnField = (typeof COLUMN_FIELDS)[number];
export type ColumnValues = Partial<Record<ColumnField, number | null>>;

/** Room for the label's own rounding: 12% of the larger value, and never less than this much. */
const COLUMN_SLACK: Readonly<Record<ColumnField, number>> = {
  energyKcal: 3, energyKj: 12, fat: 0.15, saturates: 0.15, sugars: 0.15, salt: 0.06, sodium: 0.03, carbs: 0.15, protein: 0.15, fibre: 0.15,
};

/**
 * Do the two columns of a label agree? A per-serving value should be the per-100 value times
 * serving size / 100. Fields where it isn't were read from the wrong column, misread (1.2 for
 * 12), or the serving size is wrong (a tester's "9.3 g sugar" was the 40 g serving column of a
 * cereal with 23 g per 100 g). `compared` are the fields both columns give.
 */
export function columnMismatches(per100: ColumnValues, perServing: ColumnValues, servingSize: number | null | undefined): { compared: ColumnField[]; mismatched: ColumnField[] } {
  const compared: ColumnField[] = [];
  const mismatched: ColumnField[] = [];
  const size = num(servingSize);
  if (size === null || size <= 0) return { compared, mismatched };
  for (const k of COLUMN_FIELDS) {
    const a = num(per100[k]);
    const b = num(perServing[k]);
    if (a === null || b === null || a < 0 || b < 0) continue;
    compared.push(k);
    const expected = (a * size) / 100;
    if (Math.abs(expected - b) > Math.max(0.12 * Math.max(expected, b), COLUMN_SLACK[k])) mismatched.push(k);
  }
  return { compared, mismatched };
}

/** Most of the fields disagree: the column or the serving size is wrong, not single values. */
export function columnsDisagree(c: { compared: readonly unknown[]; mismatched: readonly unknown[] }): boolean {
  return c.mismatched.length >= 2 && c.mismatched.length * 2 >= c.compared.length;
}

function emptyNutr(): Nutrients {
  return { energy_kcal: null, fat_g: null, saturates_g: null, sugars_g: null, salt_g: null };
}

export interface CompletenessInput {
  name: string;
  brand: string;
  packSize: number | null;
  ingredients: readonly string[];
  nutr: Nutrients;
  categoryId: string | null;
}

/** The 6 completeness fields (rules §3.10): name, brand, pack size, ingredients, full nutrition panel, category. */
export function completenessOf(p: CompletenessInput): number {
  const panel = Object.values(p.nutr).every((v) => v !== null);
  return [
    p.name.trim().length > 0,
    p.brand.trim().length > 0,
    p.packSize !== null && p.packSize > 0,
    p.ingredients.length > 0,
    panel,
    !!p.categoryId && p.categoryId !== "uncategorised",
  ].filter(Boolean).length;
}
