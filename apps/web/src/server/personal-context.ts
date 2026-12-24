import "server-only";
import { clearImplausibleZeros, dailyTargets, portionChoices, todaySoFar, type HealthNeeds, type Nutrients, type PortionChoices, type Targets, type TrackedNutrient } from "@nutrilens/rules";
import type { CatalogueProduct } from "@/lib/catalogue-types";
import { trackedEntry } from "./food-tracking";
import type { LogEntry } from "./log";

/**
 * What "For you, today" needs about one person and one product (personal nutrition AI plan,
 * 2026-12-23): the label values, the amounts on offer, the person's daily limits and what they
 * have logged today. Everything is worked out by the rules engine; the result page's day card
 * (components/day-fit.tsx) and the AI adviser (ai-advice.ts) both start from this.
 */
export interface DayContext {
  /** Per 100 g or ml, with the zeros the verdict treats as blanks cleared the same way. */
  per100: Nutrients;
  kind: "food" | "drink";
  choices: PortionChoices;
  targets: Targets;
  /** Logged today (Nigerian time), before this product. */
  eaten: Partial<Record<TrackedNutrient, number>>;
  /** Nutrients some entry logged today had no value for: those totals are lower bounds. */
  missing: TrackedNutrient[];
  /** One of the people the account shops for, or null for the account holder. */
  who: string | null;
  personId: string | null;
}

/** Null when there is nothing to compare: no limits for this person, or none of the values on the label. */
export function dayContext(product: CatalogueProduct, needs: HealthNeeds, recent: readonly LogEntry[], opts: { now?: Date; who?: string | null; personId?: string | null } = {}): DayContext | null {
  const targets = dailyTargets(needs);
  if (!targets.applies) return null;
  const per100 = clearImplausibleZeros(product).product.nutr;
  if (!targets.list.some((t) => typeof per100[t.nutrient] === "number")) return null;
  const eaten: DayContext["eaten"] = {};
  const missing: TrackedNutrient[] = [];
  for (const row of todaySoFar(recent.map(trackedEntry), targets, opts.now ?? new Date())) {
    eaten[row.target.nutrient] = row.amount;
    if (row.lowerBound) missing.push(row.target.nutrient);
  }
  return { per100, kind: product.kind, choices: portionChoices(product), targets, eaten, missing, who: opts.who ?? null, personId: opts.personId ?? null };
}
