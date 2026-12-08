import { describe, expect, it } from "vitest";
import { alternatives, assess, generalScore, matchLabel, parseIngredients, validateRulesConfig, DEFAULT_RULES } from "../src/index";
import type { HealthNeeds, Product, SensitivityId } from "../src/types";

/**
 * Allergen safety regressions found in the November 2026 review. Products are built the way
 * the catalogue stores them: ingredient text → top-level items, allergy advice kept apart.
 */

const BASE: Product = {
  id: "x", name: "X", brand: "B", categoryId: "c", categoryName: "C", kind: "food", packSize: 100, verified: true,
  completeness: 6, ingredients: [], mayContain: "",
  nutr: { energy_kcal: 100, fat_g: 1, saturates_g: 0.5, sugars_g: 2, salt_g: 0.1 },
};

function stored(text: string, mayContain = ""): Product {
  const p = parseIngredients(text);
  return { ...BASE, ingredients: p.items.map((i) => i.text), allergyAdvice: p.advice, mayContain };
}

const needs = (...s: SensitivityId[]): HealthNeeds => ({ conditions: [], sensitivities: s });

describe("missing ingredient list", () => {
  it("is 'Not enough data' for someone with an allergy, never 'no conflicts'", () => {
    const a = assess({ ...BASE, ingredients: [] }, needs("peanut"));
    expect(a.status).toBe("insufficient");
    expect(a.score).toBeNull();
    expect(a.evidence.map((e) => e.code)).toContain("missing_blocking");
    expect(a.evidence.map((e) => e.code)).not.toContain("clear");
  });

  it("applies to avoid words too", () => {
    expect(assess({ ...BASE, ingredients: [] }, { conditions: [], sensitivities: [], customAvoid: ["kola"] }).status).toBe("insufficient");
  });

  it("still scores for someone with no allergies", () => {
    expect(assess({ ...BASE, ingredients: [] }, { conditions: ["diabetes"], sensitivities: [] }).status).toBe("scored");
  });

  it("is never offered as a better option", () => {
    const scanned = { ...stored("Peanuts, salt"), id: "a" };
    const blank = { ...BASE, id: "b", completeness: 5, ingredients: [] };
    expect(alternatives(scanned, [blank], needs("peanut"))).toEqual([]);
    expect(alternatives(scanned, [blank], { conditions: [], sensitivities: [] })).toEqual([]);
  });
});

describe("allergy advice", () => {
  it("counts an 'Allergy advice: contains milk' line", () => {
    const a = assess(stored("Maize, sugar, salt. Allergy advice: contains milk."), needs("milk"));
    expect(a.status).toBe("not_suitable");
  });

  it("counts Open Food Facts allergen tags on a non-English list", () => {
    expect(assess(stored("Farine de blé, lait en poudre. Allergy advice: milk, gluten"), needs("milk")).status).toBe("not_suitable");
  });
});

describe("may contain", () => {
  it.each([["tree_nuts"], ["peanut"]] as const)("'May contain nuts' warns a %s allergy", (s) => {
    const a = assess(stored("Flour, sugar", "May contain nuts"), needs(s));
    expect(matchLabel(a)).toBe("Caution");
    expect(a.evidence.map((e) => e.code)).toContain("trace");
  });

  it("ignores a nut-free factory statement", () => {
    expect(assess(stored("Flour, sugar", "Made in a nut-free factory"), needs("tree_nuts")).status).toBe("scored");
  });
});

describe("joined spellings", () => {
  it.each([
    ["Soyabean oil, salt", "soy"],
    ["Wholewheat flour, salt", "gluten"],
    ["Wheatflour, salt", "gluten"],
    ["Cashewnuts, salt", "tree_nuts"],
    ["Milkfat, sugar", "milk"],
    ["Eggwhite powder", "egg"],
    ["Fishmeal, salt", "fish"],
    ["Groundnutoil, salt", "peanut"],
  ] as const)("%s is not suitable for %s", (text, s) => {
    const a = assess(stored(text), needs(s));
    expect(a.status).toBe("not_suitable");
  });

  it("names the word actually on the label", () => {
    expect(assess(stored("Wholewheat flour"), needs("gluten")).evidence[0]!.text).toMatch(/This product contains wholewheat, so/);
  });

  it("treats oatmeal as a possible gluten source", () => {
    expect(assess(stored("Oatmeal"), needs("gluten")).status).toBe("caution");
  });

  it.each([
    ["Buckwheat flour", "gluten"],
    ["Coconutmilk, sugar", "milk"],
    ["Soymilk, sugar", "milk"],
    ["Eggplant, salt", "egg"],
    ["Crayfish powder, salt", "fish"],
    ["Goat milk powder", "gluten"],
    ["Maltodextrin, sugar", "gluten"],
    ["Peanutbutter", "milk"],
    ["Veggie mix", "egg"],
  ] as const)("%s does not count for %s", (text, s) => {
    expect(assess(stored(text), needs(s)).status).toBe("scored");
  });
});

describe("negations and false alarms", () => {
  it.each([
    ["Rice, sugar (peanut free)", "peanut"],
    ["Rice, sugar. Contains no milk", "milk"],
    ["Rice, sugar, egg-free glaze", "egg"],
    ["Fish oil (EPA, DHA)", "peanut"],
    ["Cream cracker (wheat flour, palm oil)", "milk"],
  ] as const)("%s is not flagged for %s", (text, s) => {
    expect(assess(stored(text), needs(s)).status).toBe("scored");
  });

  it("a negation covers one word only, so a later allergen still counts", () => {
    expect(assess(stored("Free from milk, egg"), needs("egg")).status).toBe("not_suitable");
  });

  it("lactose-free milk is still milk for a milk allergy", () => {
    expect(assess(stored("Lactose free milk, sugar"), needs("milk")).status).toBe("not_suitable");
    expect(assess(stored("Lactose free milk, sugar"), needs("lactose")).status).toBe("scored");
  });

  it("an avoid word can't be turned into a wildcard", () => {
    expect(assess(stored("Kolanut extract"), { conditions: [], sensitivities: [], customAvoid: ["kola*"] }).status).toBe("scored");
  });
});

describe("extreme values", () => {
  it("caps the general rating when one nutrient is over twice the high level", () => {
    const cube = { ...BASE, nutr: { ...BASE.nutr, salt_g: 55 } };
    expect(generalScore(cube)).toBe(DEFAULT_RULES.redCap);
    const a = assess(cube, { conditions: [], sensitivities: [] });
    expect(a.evidence.find((e) => e.code === "capped")?.text).toMatch(/salt is more than twice/);
  });
});

describe("rules validation", () => {
  it("accepts the built-in lexicons, wildcards included", () => {
    expect(validateRulesConfig(DEFAULT_RULES, DEFAULT_RULES).ok).toBe(true);
  });
});
