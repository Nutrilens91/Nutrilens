import { describe, expect, it } from "vitest";
import { assess, type HealthNeeds, type Product } from "../src";

/**
 * Tester feedback 2026-12-23: a reason should start from the person ("your health profile
 * says…"), then the product, then what it means for them, and be said once.
 */
const product = (over: Partial<Product>): Product => ({
  id: "t",
  name: "Fruit & Fibre",
  brand: "Test",
  categoryId: "breakfast-cereals",
  categoryName: "Breakfast cereals",
  kind: "food",
  packSize: 750,
  verified: true,
  completeness: 6,
  ingredients: ["Wholegrain wheat", "Raisins", "Sugar"],
  mayContain: "",
  nutr: { energy_kcal: 368, fat_g: 3.7, saturates_g: 1.9, sugars_g: 25.3, salt_g: 0.36 },
  carbs_g: 71.7,
  protein_g: 8,
  fibre_g: 8.3,
  ...over,
});
const needs = (over: Partial<HealthNeeds>): HealthNeeds => ({ conditions: [], sensitivities: [], customAvoid: [], ...over });
const texts = (p: Product, n: HealthNeeds) => assess(p, n).evidence.map((e) => e.text);

describe("reasons tied to the person's health profile", () => {
  it("says which condition makes a high value count more", () => {
    const t = texts(product({}), needs({ conditions: ["diabetes"] }));
    expect(t).toContain("High sugar: 25.3 g per 100 g. Your health profile includes diabetes, which is why this counts more for you.");
    expect(t).toContain("Score capped at 45% because sugar is high, and your health profile (diabetes) makes it count most.");
  });

  it("keeps the plain line for someone with no conditions, and for a value their condition doesn't weigh", () => {
    expect(texts(product({}), needs({}))).toContain("High sugar: 25.3 g per 100 g.");
    const fatty = product({ nutr: { energy_kcal: 420, fat_g: 31, saturates_g: 2, sugars_g: 2, salt_g: 0.2 }, carbs_g: 30 });
    const t = texts(fatty, needs({ conditions: ["hypertension"] }));
    expect(t.some((x) => x === "High fat: 31 g per 100 g.")).toBe(true);
  });

  it("names every condition that weighs the value", () => {
    const salty = product({ nutr: { energy_kcal: 300, fat_g: 2, saturates_g: 0.5, sugars_g: 2, salt_g: 2.8 }, carbs_g: 40 });
    const t = texts(salty, needs({ conditions: ["hypertension", "kidney"] }));
    expect(t.some((x) => x.startsWith("High salt: 2.8 g per 100 g. Your health profile includes high blood pressure and kidney disease,"))).toBe(true);
  });

  it("gives an allergen one reason when the list and the name both show it under different words", () => {
    const peanut = product({ name: "Crunchy Peanut", categoryId: "snacks", ingredients: ["Groundnut", "Wheat flour", "Sugar"] });
    const allergy = assess(peanut, needs({ sensitivities: ["peanut"] })).evidence.filter((e) => e.code === "allergen");
    expect(allergy.map((e) => e.text)).toEqual(["Your health profile says you have a peanut allergy. This product contains groundnut, so it isn't suitable for you."]);
  });

  it("still infers the allergen from the name when the list doesn't show it", () => {
    const peanut = product({ name: "Crunchy Peanut", categoryId: "snacks", ingredients: [] });
    const a = assess(peanut, needs({ sensitivities: ["peanut"] }));
    expect(a.status).toBe("not_suitable");
    expect(a.evidence.some((e) => e.code === "allergen" && e.text.includes("likely contains peanut"))).toBe(true);
  });
});
