import { estimateIntake, type IntakeEstimate, type Product } from "@nutrilens/rules";

/**
 * Amount-eaten helpers for the consumption log (F13). Pure: used by the server (which computes
 * the stored estimates) and by the log form (a live preview only; the server never trusts it).
 *
 * Amounts are stored in g (food) or ml (drink). The stepper works in quarter packs. When a
 * product has no pack size on record, a "pack" is 100 g / 100 ml.
 */

export const PACK_STEP = 0.25;
export const MAX_PACKS = 3;
/** Stand-in pack when the label has no pack size. */
export const FALLBACK_UNIT = 100;

export function packUnit(packSize: number): number {
  return Number.isFinite(packSize) && packSize > 0 ? packSize : FALLBACK_UNIT;
}

export function hasPackSize(packSize: number): boolean {
  return Number.isFinite(packSize) && packSize > 0;
}

/** Rounds to the nearest quarter and clamps to [¼, 3]. NaN → 1. */
export function clampPacks(packs: number): number {
  if (!Number.isFinite(packs)) return 1;
  const q = Math.round(packs / PACK_STEP) * PACK_STEP;
  return Math.min(MAX_PACKS, Math.max(PACK_STEP, q));
}

/** Clamp an amount (g/ml) to (0, 3 packs]. Returns null for non-positive or non-finite input. */
export function clampQuantity(quantity: number, packSize: number): number | null {
  if (!Number.isFinite(quantity) || quantity <= 0) return null;
  return Math.min(quantity, packUnit(packSize) * MAX_PACKS);
}

/** Same as estimateIntake, but a product without a pack size uses the 100 g / ml stand-in. */
export function estimateFor(p: Pick<Product, "packSize" | "nutr"> & Partial<Pick<Product, "kind" | "name" | "categoryId" | "categoryName">>, quantity: number): IntakeEstimate {
  // estimateIntake reads only the pack size and the per-100 values.
  return estimateIntake({ ...(p as Product), packSize: packUnit(p.packSize) }, quantity);
}

const FRACTIONS: Record<number, string> = { 0: "", 0.25: "¼", 0.5: "½", 0.75: "¾" };

/** "1 pack", "½ pack", "1¾ packs", or "150 g" when there is no pack size. */
export function amountLabel(quantity: number, packSize: number, kind: "food" | "drink"): string {
  const unit = kind === "drink" ? "ml" : "g";
  const grams = `${Math.round(quantity * 10) / 10} ${unit}`;
  if (!hasPackSize(packSize)) return grams;
  const packs = quantity / packSize;
  const whole = Math.floor(packs + 1e-9);
  const frac = Math.round((packs - whole) * 4) / 4;
  const fracText = FRACTIONS[frac];
  if (fracText === undefined || Math.abs(packs * 4 - Math.round(packs * 4)) > 1e-6) return grams;
  const text = `${whole > 0 ? whole : ""}${fracText}` || "0";
  return `${text} ${packs > 1 ? "packs" : "pack"} (${grams})`;
}

/** "at least 2.1 g" when the total includes an unknown; "—" when nothing is known at all. */
export function formatNutrient(value: number | null, unit: "g" | "kcal", lowerBound: boolean): string {
  if (value === null) return lowerBound ? "not on the label" : "—";
  const n = unit === "kcal" ? String(Math.round(value)) : String(Math.round(value * 10) / 10);
  return `${lowerBound ? "at least " : ""}${n} ${unit}`;
}
