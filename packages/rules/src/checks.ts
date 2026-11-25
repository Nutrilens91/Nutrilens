import { KJ_PER_KCAL, SALT_PER_SODIUM, type LabelInput } from "./label";
import type { NutrientKey } from "./types";

/**
 * Per-field plausibility checks (loophole D2). Text read from a photo slips decimals
 * ("1.2 g" read as "12 g") and confuses units. Each flag names the field to re-check, so the
 * submitter and the reviewer see exactly which value to compare against the photo.
 * Flags warn; they don't block saving a draft.
 */

export type LabelField =
  | "energyKcal"
  | "energyKj"
  | "fat"
  | "saturates"
  | "sugars"
  | "salt"
  | "sodium"
  | "carbs"
  | "protein"
  | "fibre"
  | "servingSize";

export interface FieldFlag {
  field: LabelField;
  message: string;
}

const val = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function labelFlags(input: LabelInput): FieldFlag[] {
  const flags: FieldFlag[] = [];
  const per100 = input.basis !== "serving";
  const unit = input.kind === "drink" ? "ml" : "g";
  const f = {
    energyKcal: val(input.energyKcal),
    energyKj: val(input.energyKj),
    fat: val(input.fat),
    saturates: val(input.saturates),
    sugars: val(input.sugars),
    salt: val(input.salt),
    sodium: val(input.sodium),
    carbs: val(input.carbs),
    protein: val(input.protein),
    fibre: val(input.fibre),
  };

  for (const [k, v] of Object.entries(f) as [LabelField, number | null][]) {
    if (v !== null && v < 0) flags.push({ field: k, message: "Can't be negative." });
  }
  if (per100) {
    for (const k of ["fat", "saturates", "sugars", "salt", "sodium", "carbs", "protein", "fibre"] as const) {
      const v = f[k];
      if (v !== null && v > 100) flags.push({ field: k, message: `More than 100 g per 100 ${unit} isn't possible. Check the decimal point.` });
    }
  }
  if (f.saturates !== null && f.fat !== null && f.saturates > f.fat + 0.05)
    flags.push({ field: "saturates", message: "Saturated fat is higher than total fat." });
  if (f.sugars !== null && f.carbs !== null && f.sugars > f.carbs + 0.05)
    flags.push({ field: "sugars", message: "Sugars are higher than total carbohydrate." });
  if (f.salt !== null && f.sodium !== null && f.sodium > 0) {
    const ratio = f.salt / (f.sodium * SALT_PER_SODIUM);
    if (ratio < 0.85 || ratio > 1.15)
      flags.push({ field: "salt", message: `Salt should be about 2.5 × sodium (${round(f.sodium * SALT_PER_SODIUM)} g). One of them may be misread, or sodium is in mg.` });
  }
  if (f.energyKcal !== null && f.energyKj !== null && f.energyKcal > 0) {
    const ratio = f.energyKj / (f.energyKcal * KJ_PER_KCAL);
    if (ratio < 0.95 || ratio > 1.05) flags.push({ field: "energyKj", message: `kJ should be about 4.184 × kcal (${Math.round(f.energyKcal * KJ_PER_KCAL)} kJ).` });
  }
  const kcal = f.energyKcal ?? (f.energyKj !== null ? f.energyKj / KJ_PER_KCAL : null);
  if (kcal !== null && f.fat !== null && f.carbs !== null && f.protein !== null) {
    const est = 9 * f.fat + 4 * f.carbs + 4 * f.protein;
    // ±15% (D2), with a small absolute margin for low-energy foods and label rounding.
    if (Math.abs(est - kcal) > Math.max(15, est * 0.15))
      flags.push({
        field: f.energyKcal !== null ? "energyKcal" : "energyKj",
        message: `Energy doesn't match fat, carbohydrate and protein (about ${Math.round(est)} kcal). One value may be misread.`,
      });
  }
  if (input.basis === "serving") {
    const s = val(input.servingSize);
    if (s === null || s <= 0) flags.push({ field: "servingSize", message: "Values are per serving, so the serving size is needed." });
  }
  return flags;
}

/** Category comparison (D2, second pass): a value far from what similar products have. */
export function unusualForCategory(
  nutrient: NutrientKey,
  value: number | null,
  categoryValues: readonly number[],
  categoryName: string,
): string | null {
  if (value === null || categoryValues.length < 5) return null;
  const sorted = [...categoryValues].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  const max = sorted[sorted.length - 1] ?? 0;
  if (median <= 0) return null;
  if (value > Math.max(max * 1.5, median * 4)) return `Much higher than other ${categoryName.toLowerCase()} (usually about ${round(median)}). Check the decimal point.`;
  if (value > 0 && value < median / 8) return `Much lower than other ${categoryName.toLowerCase()} (usually about ${round(median)}). Check the decimal point.`;
  return null;
}

const round = (v: number) => Math.round(v * 100) / 100;
