import { describe, expect, it } from "vitest";
import { assess, generalLabel, generalScore, recommend, relatedOptions, NO_NEEDS, type HealthNeeds, type Product } from "../src";

/** Live site check of 10 Dec 2026 (rules 2026.12.2). */

const base = { brand: "Test", packSize: 500, verified: false, completeness: 6, mayContain: "", origin: "nigeria" as const, soldInNigeria: true };
const P = (o: Partial<Product> & Pick<Product, "id" | "name" | "categoryId" | "categoryName" | "kind" | "ingredients" | "nutr">): Product => ({ ...base, ...o }) as Product;

const DIABETES_BP: HealthNeeds = { conditions: ["diabetes", "hypertension"], sensitivities: ["peanut"], customAvoid: [] };

describe("general rating: a gap or a pile of High values is never Good", () => {
  const mayo = P({
    id: "mayo", name: "Golden Penny Mayonnaise", categoryId: "sauces", categoryName: "Sauces", kind: "food",
    ingredients: ["Soybean oil", "Water", "Egg yolk", "Vinegar", "Sugar", "Salt"],
    nutr: { energy_kcal: 750, fat_g: 81.5, saturates_g: 12.23, sugars_g: 1.5, salt_g: null },
  });
  it("mayonnaise with no salt value isn't Good for a guest", () => {
    const score = generalScore(mayo);
    expect(score === null || score <= 70).toBe(true);
    expect(generalLabel(score, mayo)).not.toBe("Good");
  });
  it("nor with the salt filled in: three values are High per 100 g", () => {
    const full = { ...mayo, nutr: { ...mayo.nutr, salt_g: 1.2 } };
    const a = assess(full, NO_NEEDS);
    expect(a.score).not.toBeNull();
    expect(a.score!).toBeLessThanOrEqual(70);
    expect(a.evidence.some((e) => e.code === "capped")).toBe(true);
  });
  it("a complete panel with nothing High keeps its Good rating", () => {
    const oats = P({
      id: "oats", name: "Rolled Oats", categoryId: "breakfast-cereals", categoryName: "Breakfast cereals", kind: "food",
      ingredients: ["Whole grain oats"], nutr: { energy_kcal: 370, fat_g: 7, saturates_g: 1.2, sugars_g: 1, salt_g: 0.02 },
    });
    expect(generalLabel(generalScore(oats), oats)).toBe("Good");
  });
});

describe("Better, but not a perfect match: beside a sugary drink, for someone watching sugar", () => {
  const drink = (o: Partial<Product> & Pick<Product, "id" | "name" | "ingredients" | "nutr">) =>
    P({ categoryId: "soft-drinks", categoryName: "Soft drinks", kind: "drink", ...o });
  const coke = drink({
    id: "coke", name: "Coca-Cola Original", ingredients: ["Carbonated water", "Sugar", "Colour (caramel E150d)", "Phosphoric acid", "Caffeine"],
    nutr: { energy_kcal: 42, fat_g: 0, saturates_g: 0, sugars_g: 10.6, salt_g: 0 },
  });
  const lucozade = drink({
    id: "lucozade", name: "Lucozade Energy Orange", origin: "unconfirmed",
    ingredients: ["Carbonated water", "Glucose syrup", "Orange juice", "Citric acid", "Sweeteners (aspartame, acesulfame-K)", "Caffeine"],
    nutr: { energy_kcal: 37, fat_g: 0, saturates_g: 0, sugars_g: 4.5, salt_g: 0.1 },
  });
  const ids = (xs: { product: Product }[]) => xs.map((x) => x.product.id);

  it("never the UK reduced-sugar Lucozade (sweeteners, origin unconfirmed)", () => {
    const rec = recommend(coke, [coke, lucozade], DIABETES_BP);
    expect(ids([...rec.verified, ...rec.unverified, ...rec.nearMatches])).not.toContain("lucozade");
  });
  it("nor a Nigerian record of a sweetened drink", () => {
    const rec = recommend(coke, [coke, { ...lucozade, origin: "nigeria" }], DIABETES_BP);
    expect(ids(rec.nearMatches)).not.toContain("lucozade");
  });
});

describe("a related category, when the product's own has nothing", () => {
  const noodles = P({
    id: "indomie", name: "Indomie Chicken Flavour", categoryId: "instant-noodles", categoryName: "Instant noodles", kind: "food",
    ingredients: ["Wheat flour", "Palm oil", "Salt", "Flavour enhancer"], nutr: { energy_kcal: 470, fat_g: 20, saturates_g: 9.5, sugars_g: 3, salt_g: 4.2 },
  });
  const pasta = P({
    id: "pasta", name: "Wholewheat Spaghetti", categoryId: "pasta", categoryName: "Pasta", kind: "food",
    ingredients: ["Durum wheat semolina"], nutr: { energy_kcal: 350, fat_g: 1.5, saturates_g: 0.3, sugars_g: 3, salt_g: 0.01 },
  });
  const peanutBar = P({
    id: "bar", name: "Peanut Rice Cake", categoryId: "rice", categoryName: "Rice", kind: "food",
    ingredients: ["Rice", "Peanuts"], nutr: { energy_kcal: 380, fat_g: 3, saturates_g: 0.5, sugars_g: 1, salt_g: 0.01 },
  });
  const biscuit = P({
    id: "biscuit", name: "Plain Cracker", categoryId: "biscuits", categoryName: "Biscuits", kind: "food",
    ingredients: ["Wheat flour", "Water"], nutr: { energy_kcal: 350, fat_g: 1.5, saturates_g: 0.3, sugars_g: 1, salt_g: 0.01 },
  });
  const HYP: HealthNeeds = { conditions: ["hypertension"], sensitivities: ["peanut"], customAvoid: [] };

  it("offers the pasta, and says it is a different kind of product", () => {
    const got = relatedOptions(noodles, [pasta, peanutBar, biscuit], HYP);
    expect(got.map((x) => x.product.id)).toEqual(["pasta"]);
    expect(got[0]!.shortfall?.[0]).toMatch(/different kind of product \(pasta\)/);
    expect(got[0]!.reasons.length).toBeGreaterThan(0);
  });
  it("never one that fails an allergy check, nor one from an unrelated category", () => {
    const got = relatedOptions(noodles, [peanutBar, biscuit], HYP).map((x) => x.product.id);
    expect(got).toEqual([]);
  });
  it("nothing for a category with no related ones", () => {
    expect(relatedOptions({ ...noodles, categoryId: "cooking-oil" }, [pasta], HYP)).toEqual([]);
  });
});
