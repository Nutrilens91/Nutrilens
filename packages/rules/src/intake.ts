import { hasValue } from "./assess";
import { clearImplausibleZeros } from "./quality";
import type { NutrientKey, Product } from "./types";
import { NUTRIENTS } from "./types";

export interface IntakeEstimate {
  quantity: number;
  /** null = value missing on the label; totals that include it are lower bounds. */
  sugars_g: number | null;
  salt_g: number | null;
  energy_kcal: number | null;
  /** Carbohydrate eaten (Retest 1 N7). Not part of hasGaps: many labels don't give it. */
  carbs_g: number | null;
  /** Fat and saturated fat (food tracking, 2026-12-05). Not part of hasGaps either. */
  fat_g: number | null;
  saturates_g: number | null;
  hasGaps: boolean;
}

const round1 = (v: number) => Math.round(v * 10) / 10;
/** Salt keeps two decimals: a day's limit is only a few grams (3.75 g, 3 g for a child), so 0.05 g matters. */
const round2 = (v: number) => Math.round(v * 100) / 100;

/** Per-100 values × amount eaten. Quantity is clamped to (0, 3 packs]. */
export function estimateIntake(input: Product, quantity: number): IntakeEstimate {
  // A 0 the verdict treats as a blank is a blank here too (Retest 2 R6).
  const p = input.nutr ? clearImplausibleZeros(input).product : input;
  if (!Number.isFinite(quantity) || quantity <= 0) throw new RangeError("quantity must be a positive number");
  const q = Math.min(quantity, p.packSize * 3);
  const f = q / 100;
  const sugars = p.nutr.sugars_g;
  const salt = p.nutr.salt_g;
  const kcal = p.nutr.energy_kcal;
  return {
    quantity: q,
    sugars_g: hasValue(sugars) ? round1(sugars * f) : null,
    salt_g: hasValue(salt) ? round2(salt * f) : null,
    energy_kcal: hasValue(kcal) ? Math.round(kcal * f) : null,
    carbs_g: hasValue(p.carbs_g ?? null) ? round1((p.carbs_g as number) * f) : null,
    fat_g: hasValue(p.nutr.fat_g) ? round1(p.nutr.fat_g * f) : null,
    saturates_g: hasValue(p.nutr.saturates_g) ? round1(p.nutr.saturates_g * f) : null,
    hasGaps: !hasValue(sugars) || !hasValue(salt) || !hasValue(kcal),
  };
}

export interface CompareRow {
  nutrient: NutrientKey;
  a: number | null;
  b: number | null;
  /** Which side is lower; null when equal or a value is missing. No overall winner is declared. */
  lower: "a" | "b" | null;
}

export function compareNutrients(a: Product, b: Product): CompareRow[] {
  return NUTRIENTS.map((n) => {
    const x = a.nutr[n];
    const y = b.nutr[n];
    const lower = hasValue(x) && hasValue(y) && x !== y ? (x < y ? "a" : "b") : null;
    return { nutrient: n, a: x, b: y, lower };
  });
}
