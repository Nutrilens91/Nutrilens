import { describe, expect, it } from "vitest";
import { assess, isUnchecked, matchLabel, type HealthNeeds, type Product } from "../src";

/** A usual recipe, not the pack's list (Product.ingredientsTypical): what it names counts, finding nothing isn't a pass. */
const product = (o: Partial<Product> = {}): Product => ({
  id: "p",
  name: "Short Cake",
  brand: "Test",
  categoryId: "test-biscuits",
  categoryName: "Biscuits",
  kind: "food",
  packSize: 100,
  verified: false,
  completeness: 6,
  ingredients: ["Wheat flour", "sugar", "vegetable fat", "salt"],
  ingredientsTypical: true,
  mayContain: "",
  nutr: { energy_kcal: 100, fat_g: 1, saturates_g: 0.5, sugars_g: 1, salt_g: 0.1 },
  ...o,
});
const needs = (o: Partial<Record<"conditions" | "sensitivities" | "customAvoid", string[]>> = {}): HealthNeeds => ({ conditions: [], sensitivities: [], customAvoid: [], ...o }) as unknown as HealthNeeds;

describe("a typical ingredient list", () => {
  it("is never a pass for an allergy it doesn't mention", () => {
    const a = assess(product(), needs({ sensitivities: ["milk"] }));
    expect(a.status).toBe("insufficient");
    expect(a.score).toBeNull();
    expect(isUnchecked(a)).toBe(true);
    expect(a.evidence.some((e) => e.code === "missing_blocking" && /usual recipe/.test(e.text))).toBe(true);
    expect(assess(product({ ingredientsTypical: undefined }), needs({ sensitivities: ["milk"] })).status).toBe("scored");
  });
  it("is never a pass for an avoid word or a diet", () => {
    expect(assess(product(), needs({ customAvoid: ["honey"] })).status).toBe("insufficient");
    expect(isUnchecked(assess(product(), needs({ conditions: ["halal"] })))).toBe(true);
  });
  it("still says Not suitable for an allergen it names", () => {
    const a = assess(product({ ingredients: ["Wheat flour", "milk powder"] }), needs({ sensitivities: ["milk"] }));
    expect(matchLabel(a)).toBe("Not suitable");
  });
  it("keeps the general rating, with a note", () => {
    const a = assess(product(), needs());
    expect(a.status).toBe("scored");
    expect(a.evidence.some((e) => e.code === "data" && /usual recipe/.test(e.text))).toBe(true);
  });
});
