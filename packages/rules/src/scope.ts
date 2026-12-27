/**
 * Products NutriLens doesn't rate (rules 2026.11.12; baby food is rated since 2026.12.6).
 *
 * The thresholds and weights are made for everyday packaged food and drink eaten by adults.
 * Applied to alcohol, or to supplements and medicines, they give a number that looks like advice
 * and isn't: a "Good match" wine drink. So a product in one of these categories gets no score,
 * no traffic lights, no better options and no offers; the result says plainly that this kind of
 * product isn't rated. Its ingredients and label values are still shown.
 *
 * Alcohol isn't in the catalogue at all (the product owner's decision of 2026-12-27: NutriLens is
 * about health and nutrition). The entry stays so that one somebody types or scans is recognised.
 *
 * Baby food is rated by the rules for a baby or toddler, whoever looks at it (assess.ts). Infant
 * formula and follow-on milk are the exception: they are checked against allergies and diet, and
 * get no score. They are made of fat and milk sugar on purpose, so any score here would call the
 * only safe replacement for breast milk "Poor".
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
});

export const BABY_FOOD = "baby-food";
const FORMULA =
  /\b(formula|follow[ -]?on|growing[ -]?up|(?:infant|baby|first|starter|toddler) milk|aptamil|similac|enfamil|lactogen|nutrilon|bebelac|frisolac|cow ?(?:&|and) ?gate|s-?26|sma|nan(?! bread))\b/i;

/** Infant formula, follow-on or growing-up milk: checked for allergies, never scored. */
export function isFormula(p: Pick<Product, "categoryId"> & { name?: string }): boolean {
  return p.categoryId === BABY_FOOD && FORMULA.test(p.name ?? "");
}

/** What kind of unrated product this is ("alcoholic drinks"), or null when it is rated as usual. */
export function notAssessed(p: Pick<Product, "categoryId"> & { name?: string }): string | null {
  return NOT_ASSESSED[p.categoryId] ?? (isFormula(p) ? "infant formula and follow-on milk" : null);
}

export function notAssessedText(what: string): string {
  if (what.startsWith("infant formula")) return `NutriLens doesn't rate ${what}: ask a health worker which one is right for your baby.`;
  return `NutriLens doesn't rate ${what}. Its ratings are made for everyday packaged food and drink for adults, and would mislead here.`;
}

export const NOT_ASSESSED_UNCHECKED = "It wasn't checked against your allergies or the things you avoid. Read the label.";
