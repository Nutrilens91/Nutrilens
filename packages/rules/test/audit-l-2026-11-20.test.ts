import { describe, expect, it } from "vitest";
import { assess, upgradeRulesConfig, validateRulesConfig, DEFAULT_RULES, type HealthNeeds, type Product, type RulesConfig } from "../src";

/**
 * Regression tests for a low finding of the 2026-11-20 recommendation audit: tiger nut, kola nut
 * (and its spelling "cola nut") and shea nut gave a false Caution for a peanut allergy, because
 * their "nut" matched the possible-peanut word "nut". Tree nuts excluded them, except "cola nut".
 */

const product = (ingredients: string[], mayContain = ""): Product => ({
  id: "p",
  name: "Test product",
  brand: "Test",
  categoryId: "test",
  categoryName: "Test",
  kind: "food",
  packSize: 100,
  verified: true,
  completeness: 6,
  ingredients,
  mayContain,
  nutr: { energy_kcal: 100, fat_g: 1, saturates_g: 0.5, sugars_g: 1, salt_g: 0.1 },
});
const allergy = (s: string): HealthNeeds => ({ conditions: [], sensitivities: [s], customAvoid: [] }) as unknown as HealthNeeds;

const NOT_NUTS = [
  ["Tiger nuts", "Water", "Sugar"],
  ["Tiger nut flour"],
  ["Tigernut milk"],
  ["Tiger-nut extract"],
  ["Kola nut extract", "Sugar"],
  ["Kola nuts"],
  ["Cola nut"],
  ["Shea nut butter"],
  ["Shea nut oil"],
];

describe.each(["peanut", "tree_nuts"])("%s allergy: foods called 'nut' that aren't nuts", (s) => {
  it.each(NOT_NUTS)("%j gets no nut warning (peanut was Caution)", (...ingredients) => {
    const a = assess(product(ingredients), allergy(s));
    expect(a.status).toBe("scored");
    expect(a.evidence.filter((e) => /nut/i.test(e.text))).toEqual([]);
  });

  it("a bare 'nuts' is still a possible nut", () => {
    expect(assess(product(["Sugar", "Nuts"]), allergy(s)).status).toBe("caution");
  });

  it("a real nut next to a tiger nut is still found", () => {
    const real = s === "peanut" ? "Peanuts" : "Hazelnuts";
    expect(assess(product(["Tiger nuts", real]), allergy(s)).status).toBe("not_suitable");
  });

  it("a 'may contain nuts' warning on a tiger nut drink still gives Caution", () => {
    expect(assess(product(["Tiger nuts", "Water"], "May contain nuts"), allergy(s)).status).toBe("caution");
  });

  it("a stored rules version gets the built-in exclusions", () => {
    const stored = JSON.parse(JSON.stringify(DEFAULT_RULES)) as RulesConfig;
    for (const lex of Object.values(stored.lexicons)) lex.exclusions = [];
    const up = validateRulesConfig(upgradeRulesConfig(stored), DEFAULT_RULES);
    if (!up.ok) throw new Error("invalid");
    expect(assess(product(["Kola nut extract"]), allergy(s), up.rules).status).toBe("scored");
  });
});

it("kola nut still counts as caffeine", () => {
  expect(assess(product(["Kola nut extract"]), allergy("caffeine")).status).toBe("caution");
});
