import "server-only";
import {
  analyseIntake,
  dailyTargets,
  lowerIn,
  todaySoFar,
  type HealthNeeds,
  type IntakeReport,
  type Targets,
  type TrackedEntry,
  type TrackedNutrient,
} from "@nutrilens/rules";
import { categoryProducts, getProduct } from "./catalogue";
import { listMyLogs, type LogEntry } from "./log";
import type { Session } from "./session";
import { getActiveRules } from "./rules-store";

/**
 * Personal food tracking (owner feedback 2026-12-05): the person's daily targets, what their log
 * says about the past week against them, and products to choose instead of the ones that added
 * the most of a nutrient they went over (or came close to). The analysis is the rules engine's
 * (packages/rules/src/targets.ts); this file only feeds it the log and the catalogue.
 *
 * Suggestions are as safe as better options on a result: lowerIn() applies the same pool,
 * usable-data and personal checks (allergies, intolerances, avoid words, condition limits).
 * Products staff have checked come first; others only when there is none, and are marked.
 */

/** A log entry in the analysis's terms. */
export function trackedEntry(e: LogEntry): TrackedEntry {
  return {
    eatenAt: e.eatenAt,
    productId: e.productId,
    productName: e.productName,
    scanId: e.scanId,
    values: { energy_kcal: e.energyKcal, fat_g: e.fatG, saturates_g: e.saturatesG, sugars_g: e.sugarsG, salt_g: e.saltG },
  };
}

export interface SwapOption {
  id: string;
  name: string;
  brand: string;
  /** Per 100 g or ml. */
  value: number;
  verified: boolean;
}

export interface Swap {
  nutrient: TrackedNutrient;
  /** The logged product that added the most of it. */
  from: { productId: string; productName: string; scanId: string | null; value: number; per: "100 g" | "100 ml" };
  options: SwapOption[];
}

export interface FoodTracking {
  targets: Targets;
  report: IntakeReport;
  swaps: Swap[];
}

/** At most this many nutrients get suggestions, the most urgent first. */
const MAX_SWAPS = 3;

async function swapsFor(report: IntakeReport, needs: HealthNeeds): Promise<Swap[]> {
  const rules = await getActiveRules();
  const out: Swap[] = [];
  const seen = new Set<string>();
  for (const r of report.nutrients) {
    if (out.length >= MAX_SWAPS) break;
    if (r.status !== "over" && r.status !== "near") continue;
    const main = r.contributors[0];
    if (!main || seen.has(`${main.productId}|${r.target.nutrient}`)) continue;
    seen.add(`${main.productId}|${r.target.nutrient}`);
    const product = await getProduct(main.productId);
    if (!product || !product.categoryId || product.categoryId === "uncategorised") continue;
    const from = product.nutr[r.target.nutrient];
    if (typeof from !== "number") continue;
    const category = await categoryProducts(product.categoryId);
    const checked = lowerIn(product, category.filter((c) => c.verified), needs, r.target.nutrient, rules);
    const options = checked.length ? checked : lowerIn(product, category, needs, r.target.nutrient, rules);
    out.push({
      nutrient: r.target.nutrient,
      from: { productId: product.id, productName: product.name, scanId: main.scanId, value: from, per: product.kind === "drink" ? "100 ml" : "100 g" },
      options: options.map((o) => ({ id: o.product.id, name: o.product.name, brand: o.product.brand, value: o.value, verified: o.product.verified })),
    });
  }
  return out;
}

/** The past `days` days (default 7) of this person's log against their targets, with suggestions. */
export async function foodTracking(entries: readonly LogEntry[], needs: HealthNeeds, opts: { days?: number; now?: Date } = {}): Promise<FoodTracking> {
  const targets = dailyTargets(needs);
  const report = analyseIntake(entries.map(trackedEntry), targets, opts);
  return { targets, report, swaps: targets.applies ? await swapsFor(report, needs) : [] };
}

/** Today's totals against the targets, for right after logging (no catalogue reads). */
export function todayTracking(entries: readonly LogEntry[], needs: HealthNeeds, now = new Date()) {
  return todaySoFar(entries.map(trackedEntry), dailyTargets(needs), now);
}

/** The past week's report only (no suggestions, no catalogue reads): for the home page. */
export function weekReport(entries: readonly LogEntry[], needs: HealthNeeds, now = new Date()): IntakeReport {
  return analyseIntake(entries.map(trackedEntry), dailyTargets(needs), { now });
}

/** This person's entries from the last `hours` hours, newest first. */
export function logsFromLastHours(session: Session, hours: number, owner?: string | null): Promise<LogEntry[]> {
  // The account holder's, or one of the people they shop for.
  return listMyLogs(session, { since: new Date(Date.now() - hours * 60 * 60 * 1000), owner: owner ?? null });
}
