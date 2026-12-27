import { describe, expect, it } from "vitest";
import { assess, DEFAULT_RULES, generalLabel, generalScore, isUnchecked, matchLabel, recommend, wantsBetterOption, type HealthNeeds, type Product } from "../src";

/**
 * Rules 2026.11.12: alcohol, supplements and medicines are not rated (scope.ts). Baby food was
 * the third until 2026.12.6.
 * No score, no status that reads as a verdict, no options; and nothing else changes.
 */
const product = (o: Partial<Product>): Product => ({
  id: "p",
  name: "Test product",
  brand: "Test",
  categoryId: "soft-drinks",
  categoryName: "Soft drinks",
  kind: "drink",
  packSize: 330,
  verified: true,
  completeness: 6,
  ingredients: ["Water", "Sugar", "Milk powder"],
  mayContain: "",
  nutr: { energy_kcal: 20, fat_g: 0, saturates_g: 0, sugars_g: 1, salt_g: 0.01 },
  ...o,
});
const needs = (conditions: string[] = [], sensitivities: string[] = [], customAvoid: string[] = []): HealthNeeds =>
  ({ conditions, sensitivities, customAvoid }) as unknown as HealthNeeds;

describe("products NutriLens doesn't rate", () => {
  for (const [categoryId, what] of [
    ["alcohol", "alcoholic drinks"],
    ["supplements", "supplements and medicines"],
  ] as const) {
    it(`${categoryId}: no score, no verdict, and it says why`, () => {
      const p = product({ categoryId });
      // The same values in an ordinary category are a good score: this is what must not be shown.
      expect(assess(product({}), needs()).score).toBeGreaterThanOrEqual(75);
      const a = assess(p, needs());
      expect(a).toMatchObject({ status: "not_assessed", score: null, capped: false, hits: [], unchecked: false });
      // Alcohol also carries a visible warning for everyone (Retest 1 N1).
      expect(a.evidence).toHaveLength(categoryId === "alcohol" ? 2 : 1);
      if (categoryId === "alcohol") expect(a.evidence[0]?.text).toMatch(/^Alcoholic drink/);
      expect(a.evidence.at(-1)?.text).toContain(`doesn't rate ${what}`);
      expect(matchLabel(a)).toBe("Not rated");
      expect(generalScore(p)).toBeNull();
      expect(generalLabel(generalScore(p), p)).toBe("Not rated");
    });
  }

  it("says the allergy checks didn't run, to people who have some, and counts as unchecked", () => {
    const p = product({ categoryId: "alcohol" });
    for (const n of [needs([], ["milk"]), needs([], [], ["sugar"])]) {
      const a = assess(p, n);
      // Milk powder is in the list: an ordinary product would be Not suitable. Here nothing is judged.
      expect(a.status).toBe("not_assessed");
      expect(a.evidence.map((e) => e.text).join(" ")).toContain("wasn't checked against your allergies");
      expect(isUnchecked(a)).toBe(true);
    }
    expect(assess(product({}), needs([], ["milk"])).status).toBe("not_suitable");
    // A condition alone has no allergy checks to miss.
    expect(isUnchecked(assess(p, needs(["diabetes"])))).toBe(false);
  });

  it("offers no options and is never offered as one", () => {
    const wine = product({ id: "w", categoryId: "alcohol" });
    const others = [product({ id: "a", categoryId: "alcohol" }), product({ id: "b", categoryId: "alcohol", verified: false })];
    expect(wantsBetterOption(assess(wine, needs()))).toBe(false);
    const rec = recommend(wine, others, needs());
    expect([rec.verified, rec.unverified, rec.empty]).toEqual([[], [], "not_assessed"]);
  });

  it("every other category is rated exactly as before", () => {
    expect(assess(product({ categoryId: "cheese", kind: "food" }), needs()).status).toBe("scored");
    expect(generalLabel(null, product({}))).toBe("Not enough data");
    expect(generalLabel(80)).toBe("Good");
  });
});

describe("baby food (rules 2026.12.6)", () => {
  const cereal = (o: Partial<Product> = {}) =>
    product({ name: "Baby cereal", categoryId: "baby-food", kind: "food", packSize: 400, ingredients: ["Wheat flour", "Milk powder", "Sugar"], nutr: { energy_kcal: 400, fat_g: 9, saturates_g: 3, sugars_g: 28, salt_g: 0.3 }, ...o });

  it("is rated by the baby rules, whoever looks at it", () => {
    const a = assess(cereal(), needs());
    expect(a.status).toBe("scored");
    expect(a.score).toBeLessThanOrEqual(45);
    expect(a.score).toBe(assess(cereal(), needs(["infant"])).score);
    expect(a.personal).toBe(false);
    // Nobody is told their own profile has a baby in it.
    expect(a.evidence.map((e) => e.text).join(" ")).not.toMatch(/your health profile/i);
    const withDiabetes = assess(cereal(), needs(["diabetes"])).evidence.map((e) => e.text).join(" ");
    expect(withDiabetes).toContain("Your health profile includes diabetes, and this is food for a baby or toddler");
    expect(withDiabetes).not.toMatch(/profile \(?[^.]*and baby or toddler/);
    expect(assess(cereal({ ingredients: ["Oats"], nutr: { energy_kcal: 370, fat_g: 3, saturates_g: 0.6, sugars_g: 1, salt_g: 0.02 } }), needs()).score).toBeGreaterThanOrEqual(75);
  });
  it("runs the allergy checks", () => {
    expect(assess(cereal(), needs([], ["milk"])).status).toBe("not_suitable");
    expect(assess(cereal({ ingredients: [] }), needs([], ["milk"]))).toMatchObject({ status: "insufficient", unchecked: true });
  });
  it("formula is checked for allergies and never scored", () => {
    const formula = cereal({ name: "Follow on milk", ingredients: ["Skimmed milk", "Vegetable oils", "Lactose"] });
    const a = assess(formula, needs());
    expect(a).toMatchObject({ status: "not_assessed", score: null });
    expect(a.evidence.some((e) => e.code === "high" || e.code === "capped")).toBe(false);
    expect(matchLabel(a)).toBe("Not rated");
    expect(generalLabel(null, formula)).toBe("Not rated");
    expect(assess(formula, needs([], ["milk"])).status).toBe("not_suitable");
    // With no list, the name alone still warns; a name that says nothing is "couldn't be checked".
    expect(assess({ ...formula, ingredients: [] }, needs([], ["milk"])).status).not.toBe("scored");
    expect(assess({ ...formula, name: "Aptamil", ingredients: [] }, needs([], ["peanut"]))).toMatchObject({ status: "not_assessed", unchecked: true });
  });
});

it("is rules version 2026.12.6", () => {
  expect(DEFAULT_RULES.version).toBe("2026.12.6");
});
