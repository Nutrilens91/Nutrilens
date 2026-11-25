import type { NutrientKey, Product, RulesConfig } from "./types";

/**
 * Foods eaten a little at a time (rules 2026.11.25, fix plan P0-09).
 *
 * Per 100 g, a seasoning cube is 62 g of salt; nobody eats 100 g of it. One 4 g cube has about
 * 2.5 g, which is still half a day's salt: a real verdict needs the real portion. For these
 * categories the score uses one portion (the label's serving size when it gives a believable
 * one, otherwise a typical portion) against portion thresholds, and the result says which
 * portion it used. Everything else stays per 100 g/ml (UK FSA).
 *
 * Portion thresholds: "low" is 5% of the adult reference intake in one portion, "high" is 25%
 * (salt 6 g, sugars 90 g, fat 70 g, saturates 20 g, energy 2,000 kcal). NutriLens guidance;
 * needs dietitian sign-off like every threshold.
 */

export interface PortionRule {
  /** Typical portion in g (all of these are foods). */
  size: number;
  /** "one cube", "one tablespoon". */
  label: string;
  /** Plural noun for the explanation ("Seasoning cubes are used…"). */
  what: string;
}

export const SMALL_PORTION: Readonly<Record<string, PortionRule>> = {
  "seasoning-cubes": { size: 4, label: "one cube", what: "Seasoning cubes" },
  spreads: { size: 10, label: "one portion", what: "Spreads" },
  "tomato-paste": { size: 15, label: "one tablespoon", what: "Tomato paste" },
  sugar: { size: 5, label: "one teaspoon", what: "Sugar and sweeteners" },
  sauces: { size: 15, label: "one tablespoon", what: "Sauces" },
};

/** Per-portion bands: [low, high] for one portion (5% and 25% of the reference intake). */
export const PORTION_THRESHOLDS: Readonly<Record<NutrientKey, readonly [number, number]>> = {
  salt_g: [0.3, 1.5],
  sugars_g: [4.5, 22.5],
  fat_g: [3.5, 17.5],
  saturates_g: [1, 5],
  energy_kcal: [100, 500],
};

export interface PortionBasis {
  size: number;
  label: string;
  what: string;
  /** True when the size came from the label's own serving size. */
  fromLabel: boolean;
}

/** The portion a product is scored on, or null to score per 100 g/ml as usual. */
export function portionFor(p: Pick<Product, "categoryId" | "kind" | "servingSize">): PortionBasis | null {
  const rule = SMALL_PORTION[p.categoryId];
  if (!rule || p.kind !== "food") return null;
  const s = p.servingSize;
  // A label's serving within reason for the category (a "serving" of 100 g of cubes isn't one).
  if (typeof s === "number" && Number.isFinite(s) && s > 0 && s <= rule.size * 4)
    return { size: s, label: `one serving (${s} g)`, what: rule.what, fromLabel: true };
  return { size: rule.size, label: `${rule.label} (${rule.size} g)`, what: rule.what, fromLabel: false };
}

/** The product's values for one portion, and the rules with portion thresholds for its kind. */
export function portionView(p: Product, rules: RulesConfig, basis: PortionBasis): { product: Product; rules: RulesConfig } {
  const f = basis.size / 100;
  const scale = (v: number | null) => (typeof v === "number" ? Math.round(v * f * 100) / 100 : v);
  const nutr = {
    energy_kcal: scale(p.nutr.energy_kcal),
    fat_g: scale(p.nutr.fat_g),
    saturates_g: scale(p.nutr.saturates_g),
    sugars_g: scale(p.nutr.sugars_g),
    salt_g: scale(p.nutr.salt_g),
  };
  return {
    product: { ...p, nutr },
    rules: { ...rules, thresholds: { ...rules.thresholds, [p.kind]: PORTION_THRESHOLDS } },
  };
}
