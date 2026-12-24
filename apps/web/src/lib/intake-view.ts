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

/**
 * "at least 2.1 g" when the total includes an unknown; "—" when nothing is known at all.
 * A non-zero amount never shows as "0": 0.04 g is "less than 0.1 g" (UX audit 2026-11-28).
 */
export function formatNutrient(value: number | null, unit: "g" | "kcal", lowerBound: boolean): string {
  if (value === null) return lowerBound ? "not on the label" : "—";
  const rounded = unit === "kcal" ? Math.round(value) : Math.round(value * 10) / 10;
  if (rounded === 0 && value > 0) {
    const under = unit === "kcal" ? "1 kcal" : "0.1 g";
    return lowerBound ? `at least a trace (under ${under} on the labels that list it)` : `less than ${under}`;
  }
  return `${lowerBound ? "at least " : ""}${rounded} ${unit}`;
}

// ---------------------------------------------------------------- insights (F14)

/** The numbers Insights needs from a log entry (a LogEntry has them). */
export interface IntakeEntryNumbers {
  eatenAt: Date;
  carbsG?: number | null;
  fatG?: number | null;
  saturatesG?: number | null;
  sugarsG: number | null;
  saltG: number | null;
  energyKcal: number | null;
}

export interface IntakeNutrientSummary {
  /** Unrounded, so a small amount isn't shown as 0. null when no entry had this value. */
  total: number | null;
  /** Average per day logged; null until there are MIN_DAYS_FOR_AVERAGE days logged. */
  perDay: number | null;
  /** Some entry is missing this value: the total is a lower bound. */
  lowerBound: boolean;
}

export interface IntakeSummary {
  days: number;
  count: number;
  /** Different days (Nigerian time) with at least one entry in the window. */
  daysLogged: number;
  /** True once there are enough days logged for a daily average to mean something. */
  averages: boolean;
  sugars: IntakeNutrientSummary;
  salt: IntakeNutrientSummary;
  kcal: IntakeNutrientSummary;
  carbs: IntakeNutrientSummary;
  fat: IntakeNutrientSummary;
  saturates: IntakeNutrientSummary;
}

/**
 * Averages need this many different days logged (UX audit 2026-11-28: one day's entry was
 * divided by 7 and by 30, which read as a tiny daily amount).
 */
export const MIN_DAYS_FOR_AVERAGE = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const FUTURE_SLACK_MS = 5 * 60 * 1000;
/** Nigeria is UTC+1 all year (no daylight saving), so a day is the UTC date of time + 1 h. */
const watDay = (d: Date) => new Date(d.getTime() + 60 * 60 * 1000).toISOString().slice(0, 10);

/**
 * Totals for the last `days` days (whole Nigerian calendar days, today and the ones before it,
 * the same days as the week's chart from analyseIntake), the number of days logged, and an
 * average per day logged once there are at least MIN_DAYS_FOR_AVERAGE.
 * The average is over the days with entries, not the whole window, and the page says so.
 */
export function summariseIntake(entries: readonly IntakeEntryNumbers[], days: number, now = new Date()): IntakeSummary {
  const since = Date.parse(`${watDay(now)}T00:00:00+01:00`) - (days - 1) * DAY_MS;
  const inWindow = entries.filter((e) => e.eatenAt.getTime() >= since && e.eatenAt.getTime() <= now.getTime() + FUTURE_SLACK_MS);
  const daysLogged = new Set(inWindow.map((e) => watDay(e.eatenAt))).size;
  const averages = daysLogged >= MIN_DAYS_FOR_AVERAGE;
  const sum = (pick: (e: IntakeEntryNumbers) => number | null | undefined): IntakeNutrientSummary => {
    let total = 0;
    let known = 0;
    let missing = 0;
    for (const e of inWindow) {
      const v = pick(e);
      if (v === null || v === undefined || !Number.isFinite(v)) missing++;
      else {
        total += v;
        known++;
      }
    }
    if (!known) return { total: null, perDay: null, lowerBound: missing > 0 };
    return { total, perDay: averages ? total / daysLogged : null, lowerBound: missing > 0 };
  };
  return {
    days,
    count: inWindow.length,
    daysLogged,
    averages,
    sugars: sum((e) => e.sugarsG),
    salt: sum((e) => e.saltG),
    kcal: sum((e) => e.energyKcal),
    carbs: sum((e) => e.carbsG),
    fat: sum((e) => e.fatG),
    saturates: sum((e) => e.saturatesG),
  };
}
