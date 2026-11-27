import { describe, expect, it } from "vitest";
import { assess, recommend, matchLabel, type ConditionId, type HealthNeeds, type Product } from "../src";

/**
 * Task list after Retest 4 (2026-11-27): A3 (restored products without an ingredient list stay
 * safe) and C4 (caffeine from the brand and category).
 */
const needs = (conditions: ConditionId[], sensitivities: string[] = []): HealthNeeds => ({ conditions, sensitivities }) as unknown as HealthNeeds;

const product = (o: Partial<Product>): Product => ({
  id: "p",
  name: "Test product",
  brand: "Test",
  categoryId: "test",
  categoryName: "Test",
  kind: "food",
  packSize: 500,
  verified: false,
  trust: "community",
  origin: "nigeria",
  completeness: 6,
  ingredients: ["Rice"],
  mayContain: "",
  nutr: { energy_kcal: 100, fat_g: 1, saturates_g: 0.5, sugars_g: 1, salt_g: 0.1 },
  ...o,
});
const noPanel = { energy_kcal: null, fat_g: null, saturates_g: null, sugars_g: null, salt_g: null };

describe("A3: a product with no ingredient list", () => {
  const peanutButter = product({ name: "Peanut Butter Creamy", brand: "Nutzy", categoryId: "spreads", ingredients: [], nutr: noPanel });
  const noodles = product({
    name: "Indomie Chicken Flavor",
    brand: "Indomie",
    categoryId: "instant-noodles",
    ingredients: [],
    nutr: { energy_kcal: 450, fat_g: 18, saturates_g: 8, sugars_g: 3, salt_g: 1.4 },
  });

  it("Peanut Butter Creamy is Not suitable for a peanut allergy (the name check still applies)", () => {
    expect(matchLabel(assess(peanutButter, needs([], ["peanut"])))).toBe("Not suitable");
  });

  it("is Not enough data for an allergy the name doesn't speak to", () => {
    const a = assess(noodles, needs([], ["sesame"]));
    expect(matchLabel(a)).toBe("Not enough data");
    expect(a.unchecked).toBe(true);
  });

  it("is Not enough data for a diet, not a pass", () => {
    for (const diet of ["halal", "vegetarian", "vegan"] as ConditionId[]) {
      const cereal = product({ name: "Golden Morn", categoryId: "breakfast-cereals", ingredients: [], nutr: { energy_kcal: 373, fat_g: 3, saturates_g: 0.8, sugars_g: 8, salt_g: 0.4 } });
      const a = assess(cereal, needs([diet]));
      expect(matchLabel(a), diet).toBe("Not enough data");
      expect(a.evidence.map((e) => e.text).join(" ")).toMatch(/couldn't be checked against your diet/);
    }
  });

  it("the name still speaks for a diet: chicken noodles are not vegetarian", () => {
    expect(["Not suitable", "Caution"]).toContain(matchLabel(assess(noodles, needs(["vegetarian"]))));
  });

  it("plain water needs no list", () => {
    const water = product({ name: "Faro Table Water", brand: "Faro", categoryId: "water", kind: "drink", ingredients: [], nutr: noPanel });
    expect(matchLabel(assess(water, needs(["vegan"])))).not.toBe("Not enough data");
  });

  it("is never offered as an alternative", () => {
    const worse = product({ id: "w", name: "Sweet Flakes", categoryId: "breakfast-cereals", ingredients: ["maize", "sugar", "salt"], nutr: { energy_kcal: 400, fat_g: 2, saturates_g: 1, sugars_g: 30, salt_g: 1 } });
    const better = product({ id: "b", name: "Plain Flakes", categoryId: "breakfast-cereals", ingredients: [], nutr: { energy_kcal: 360, fat_g: 1, saturates_g: 0.2, sugars_g: 2, salt_g: 0.1 } });
    const ids = (r: ReturnType<typeof recommend>) => [...r.verified, ...r.unverified].map((x) => x.product.id);
    // With a list it would be offered (so the test means something); without one, never.
    expect(ids(recommend(worse, [worse, { ...better, ingredients: ["maize", "salt"] }], needs([])))).toContain("b");
    expect(ids(recommend(worse, [worse, better], needs([])))).not.toContain("b");
  });
});

describe("C4: caffeine from the brand and category", () => {
  const zero = product({
    name: "Zero Sugar",
    brand: "Coca-Cola",
    categoryId: "soft-drinks",
    kind: "drink",
    ingredients: [],
    nutr: { energy_kcal: 0, fat_g: 0, saturates_g: 0, sugars_g: 0, salt_g: 0.02 },
  });

  it("Coca-Cola Zero Sugar raises a caffeine reason for heart disease, even shown as 'Zero Sugar'", () => {
    for (const p of [zero, { ...zero, name: "Coca-Cola Zero Sugar" }, { ...zero, name: "Coke Zero", brand: "" }]) {
      const text = assess(p, needs(["heart"])).evidence.map((e) => e.text).join(" ");
      expect(text, p.name).toMatch(/caffeine/i);
    }
  });

  it("with a list in another language too", () => {
    const de = { ...zero, ingredients: ["Wasser mit Kohlensäure", "Farbstoff E150d", "Säuerungsmittel Phosphorsäure", "Süßungsmittel", "Aroma"] };
    expect(assess(de, needs(["heart"])).evidence.map((e) => e.text).join(" ")).toMatch(/caffeine/i);
  });

  it("Pepsi's colas count; their other drinks don't", () => {
    expect(assess({ ...zero, name: "Max", brand: "Pepsi" }, needs(["heart"])).evidence.map((e) => e.text).join(" ")).toMatch(/caffeine/i);
    for (const [name, brand] of [["Fanta Orange", "Coca-Cola"], ["Mirinda Pineapple", "PepsiCo"], ["Sprite", "Coca-Cola"]] as const) {
      const text = assess({ ...zero, name, brand }, needs(["heart"])).evidence.map((e) => e.text).join(" ");
      expect(text, name).not.toMatch(/caffeine/i);
    }
  });

  it("an energy drink counts from its category", () => {
    const e = { ...zero, name: "Power Horse", brand: "Power Horse", categoryId: "energy-drinks" };
    expect(assess(e, needs(["heart"])).evidence.map((x) => x.text).join(" ")).toMatch(/caffeine/i);
  });
});
