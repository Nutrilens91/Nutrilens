import { describe, expect, it } from "vitest";
import { assess, classifyWater, generalScore, matchLabel, type ConditionId, type HealthNeeds, type Product, type SensitivityId } from "../src";

const drink = (over: Partial<Product>): Product => ({
  id: "w", name: "Table Water", brand: "B", categoryId: "water", categoryName: "Water", kind: "drink", packSize: 750,
  verified: false, completeness: 3, mayContain: "", ingredients: [],
  nutr: { energy_kcal: null, fat_g: null, saturates_g: null, sugars_g: null, salt_g: null }, ...over,
});
const needs = (conditions: ConditionId[] = [], sensitivities: SensitivityId[] = [], customAvoid: string[] = []): HealthNeeds => ({ conditions, sensitivities, customAvoid });
const texts = (p: Product, n: HealthNeeds) => assess(p, n).evidence.map((e) => e.text);
const ALL: ConditionId[] = ["hypertension", "diabetes", "weight", "cholesterol", "heart", "kidney", "fatty_liver"];
const ZERO = { energy_kcal: 0, fat_g: 0, saturates_g: 0, sugars_g: 0 };

describe("water is recommended to everyone", () => {
  it("scores 100 with no nutrition panel or ingredient list, whatever the needs", () => {
    for (const n of [needs(), needs(ALL), needs([], ["milk", "peanut", "fish"]), needs(["kidney"], ["gluten"])]) {
      const a = assess(drink({}), n);
      expect(a.status).toBe("scored");
      expect(a.score).toBe(100);
      expect(matchLabel(a)).toBe("Good match");
      expect(a.evidence[0]?.text).toMatch(/^Recommended: plain water is the healthiest everyday drink/);
    }
    expect(generalScore(drink({}))).toBe(100);
  });

  it("is not suitable with a declared water allergy or a 'water' avoid word, and never says 'Recommended' then", () => {
    for (const n of [needs([], ["water"]), needs([], [], ["water"])]) {
      const a = assess(drink({}), n);
      expect(a.status).toBe("not_suitable");
      expect(a.evidence.some((e) => e.text.startsWith("Recommended"))).toBe(false);
    }
  });

  it("a water allergy doesn't affect other drinks that contain water", () => {
    const juice = drink({
      name: "Orange drink", categoryId: "juice-drinks", ingredients: ["Water", "Sugar", "Orange juice"],
      nutr: { energy_kcal: 40, fat_g: 0, saturates_g: 0, sugars_g: 9, salt_g: 0 },
    });
    expect(assess(juice, needs([], ["water"])).status).toBe("scored");
  });

  it("tells people who may be on a fluid limit to count it, instead of giving a daily amount", () => {
    expect(texts(drink({}), needs(["kidney"])).some((t) => t.startsWith("If your doctor or dialysis team has set a fluid limit"))).toBe(true);
    expect(texts(drink({}), needs(["heart"])).some((t) => t.startsWith("Adults need about 2 litres"))).toBe(false);
    expect(texts(drink({}), needs()).some((t) => t.startsWith("Adults need about 2 litres"))).toBe(true);
  });

  it("is named the swap for sugary drinks with diabetes", () => {
    expect(texts(drink({}), needs(["diabetes"]))).toContain("The best swap for sugary drinks: water doesn't raise blood sugar and adds no calories.");
  });

  it("flags sodium in mineral water for people who limit salt (EU 20 / 200 mg per litre)", () => {
    const salty = drink({ name: "Natural mineral water", nutr: { ...ZERO, salt_g: 0.1 } }); // 400 mg/l
    expect(texts(salty, needs(["hypertension"])).some((t) => t.startsWith("This water has about 400 mg of sodium per litre"))).toBe(true);
    expect(texts(salty, needs()).some((t) => t.includes("mg of sodium"))).toBe(false);
    const low = drink({ nutr: { ...ZERO, salt_g: 0.002 } });
    expect(texts(low, needs(["heart"]))).toContain("Very low in sodium (under 20 mg per litre): suitable for a low-sodium diet.");
  });
});

describe("kinds of water", () => {
  it.each([
    ["Faro Table Water", [], "still"],
    ["Bottle Water", ["Treated Water"], "still"],
    ["Sparkling water", [], "sparkling"],
    ["Mineral water", ["Natural mineral water", "Carbon dioxide"], "sparkling"],
    ["Club Soda", ["Carbonated water", "Sodium bicarbonate"], "soda_water"],
    ["Indian Tonic Water", ["Carbonated water", "Sugar", "Citric acid", "Quinine"], "tonic"],
    ["Lemon flavoured water", ["Water", "Lemon flavouring"], "flavoured"],
    ["Coconut water", ["Coconut water"], "coconut"],
    ["Still water", ["Water", "Sugar"], "flavoured"],
  ] as const)("%s → %s", (name, ingredients, type) => {
    expect(classifyWater(drink({ name, ingredients: [...ingredients] }))?.type).toBe(type);
  });

  it.each(["Button Mushrooms in Water", "Tuna chunks in spring water", "Watermelon juice", "Fresh waterleaf", "Water crackers"])(
    "%s isn't water",
    (name) => {
      expect(classifyWater(drink({ name, categoryId: "uncategorised", kind: "food" }))).toBeNull();
    },
  );

  it("isn't fooled by a nutrition panel pasted into the ingredients", () => {
    const p = drink({ name: "AQUARINA TABLE WATER", ingredients: ["Nutrition Facts Serving Size: 1L Calories: 0 - Total Fat: 0g - Sodium: 0mg - Total Sugars: 0g"] });
    expect(classifyWater(p)?.type).toBe("still");
  });

  it("sparkling and soda water explain bubbles and sodium", () => {
    const soda = drink({ name: "Soda water", ingredients: ["Carbonated water", "Sodium bicarbonate"] });
    const t = texts(soda, needs(["hypertension"]));
    expect(t.some((x) => x.startsWith("Soda water usually has added sodium salts") && x.includes("As you limit salt"))).toBe(true);
    expect(t.some((x) => x.startsWith("The bubbles make it slightly acidic"))).toBe(true);
    // No sodium value and usually added sodium: below Good for someone limiting salt (audit M5),
    // still 100 for everyone else.
    expect(assess(soda, needs(["hypertension"])).score).toBe(70);
    expect(assess(soda, needs(["diabetes"])).score).toBe(100);
  });

  it("tonic and flavoured water are scored like any drink, with a note saying why they aren't water", () => {
    const tonic = drink({ name: "Tonic water", ingredients: ["Carbonated water", "Sugar", "Quinine"], nutr: { energy_kcal: 37, fat_g: 0, saturates_g: 0, sugars_g: 8.9, salt_g: 0.02 } });
    const a = assess(tonic, needs(["diabetes"]));
    // 8.9 g sugar per 100 ml: a sugary drink, Not suitable with diabetes (fix list 2026-11-28 P1-1).
    expect(a.status).toBe("not_suitable");
    expect(assess(tonic, needs()).score).toBeLessThan(100);
    expect(a.evidence.some((e) => e.text.startsWith("Tonic water isn't plain water"))).toBe(true);
    expect(a.evidence.some((e) => e.text.startsWith("Recommended"))).toBe(false);
    // A flavoured water with no panel stays "Not enough data": it may be sugary.
    expect(assess(drink({ name: "Strawberry water" }), needs()).status).toBe("insufficient");
  });

  it("coconut water warns about potassium with kidney disease", () => {
    const c = drink({ name: "Coconut water", ingredients: ["Coconut water"], nutr: { energy_kcal: 19, fat_g: 0, saturates_g: 0, sugars_g: 4, salt_g: 0.05 } });
    expect(texts(c, needs(["kidney"])).some((t) => t.startsWith("Coconut water is naturally high in potassium"))).toBe(true);
  });
});
