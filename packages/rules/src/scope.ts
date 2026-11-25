/**
 * Products NutriLens doesn't rate (rules 2026.11.12).
 *
 * The thresholds and weights are made for everyday packaged food and drink eaten by adults.
 * Applied to alcohol, to supplements and medicines, or to food for babies they give a number
 * that looks like advice and isn't: a "green" infant formula, a "Good match" wine drink. So a
 * product in one of these categories gets no score, no traffic lights, no better options and
 * no offers; the result says plainly that this kind of product isn't rated. Its ingredients and
 * label values are still shown.
 *
 * The allergy, intolerance and avoid-word checks don't run either, and the result says so to
 * anyone who has some (it counts as "couldn't be checked" for safety alerts): half a verdict
 * on a product we otherwise refuse to judge would be read as the whole one.
 *
 * Keyed by category id (migration 0012). Needs dietitian sign-off like every rules change.
 */
import type { Product } from "./types";

export const NOT_ASSESSED: Readonly<Record<string, string>> = Object.freeze({
  alcohol: "alcoholic drinks",
  supplements: "supplements and medicines",
  "baby-food": "baby food and infant formula",
});

/** What kind of unrated product this is ("alcoholic drinks"), or null when it is rated as usual. */
export function notAssessed(p: Pick<Product, "categoryId">): string | null {
  return NOT_ASSESSED[p.categoryId] ?? null;
}

export function notAssessedText(what: string): string {
  return `NutriLens doesn't rate ${what}. Its ratings are made for everyday packaged food and drink for adults, and would mislead here.`;
}

export const NOT_ASSESSED_UNCHECKED = "It wasn't checked against your allergies or the things you avoid. Read the label.";
