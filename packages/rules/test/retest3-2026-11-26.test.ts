import { describe, expect, it } from "vitest";
import { assess, generalLabel, generalScore, matchLabel, passesConditionLimits, type ConditionId, type HealthNeeds, type Product } from "../src";

/**
 * Retest 3 (2026-11-26), "NutriLens Pending Issues": S1 to S4.
 */
const needs = (conditions: ConditionId[], sensitivities: string[] = []): HealthNeeds => ({ conditions, sensitivities }) as unknown as HealthNeeds;
const D = needs(["cholesterol", "heart", "gout"]);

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
// Pepsi Cola as on record: 10.6 g sugar per 100 ml, a 330 ml serving, caffeine in the flavourings.
const pepsi = product({
  name: "Pepsi Cola",
  kind: "drink",
  categoryId: "soft-drinks",
  packSize: 330,
  servingSize: 330,
  ingredients: ["carbonated water", "sugar", "colour (caramel e150d)", "acid (e338)", "flavourings (incl, caffeine and natural plant extracts)"],
  nutr: { energy_kcal: 44, fat_g: 0, saturates_g: 0, sugars_g: 10.6, salt_g: 0.01 },
});
const vitality = product({
  name: "Vitality Margarine",
  categoryId: "spreads",
  ingredients: ["Vegetable Shortening", "water", "Milk", "Salt", "Emulsifier (E471, E322)"],
  nutr: { energy_kcal: 720, fat_g: 80, saturates_g: 42, sugars_g: null, salt_g: 0.39 },
});

describe("S1: sugar and caffeine count for heart disease and gout", () => {
  it("Pepsi Cola is a Poor match, not Good, for profile D", () => {
    const a = assess(pepsi, D);
    expect(matchLabel(a)).toBe("Poor match");
    expect(a.evidence.map((e) => e.text).join(" ")).toMatch(/Sugary drink: about 35 g of sugar/);
  });
  it("Pepsi and other sugary drinks are not options with heart disease or gout", () => {
    expect(passesConditionLimits(pepsi, needs(["heart"]))).toBe(false);
    expect(passesConditionLimits(pepsi, needs(["gout"]))).toBe(false);
    const low = { ...pepsi, nutr: { ...pepsi.nutr, sugars_g: 0, energy_kcal: 1 } };
    expect(passesConditionLimits(low, needs(["heart"]))).toBe(true);
  });
  it("caffeine lowers the score with heart disease", () => {
    const noCaffeine = { ...pepsi, name: "Soda", nutr: { ...pepsi.nutr, sugars_g: 2 }, ingredients: ["carbonated water", "flavourings"] };
    const caffeine = { ...noCaffeine, ingredients: ["carbonated water", "caffeine"] };
    expect(assess(caffeine, needs(["heart"])).score ?? 0).toBeLessThan(assess(noCaffeine, needs(["heart"])).score ?? 0);
  });
});

describe("S2: a margarine is rated, not 'Not enough data'", () => {
  it("missing sugar doesn't block when fat gives the energy", () => {
    const a = assess(vitality, D);
    expect(a.status).not.toBe("insufficient");
    expect(a.evidence.map((e) => e.text).join(" ")).toMatch(/Sugar isn't on the label/);
  });
  it("42 g saturated fat per 100 g is Poor with high cholesterol", () => {
    const a = assess(vitality, needs(["cholesterol"]));
    expect(["Poor match", "Caution", "Not suitable"]).toContain(matchLabel(a));
    expect(a.score ?? 0).toBeLessThanOrEqual(45);
    expect(a.evidence.map((e) => e.text).join(" ")).toMatch(/Very high in saturated fat/);
  });
  it("a chocolate spread with no sugar value still needs one", () => {
    const choc = product({ categoryId: "spreads", nutr: { energy_kcal: 540, fat_g: 30, saturates_g: 10, sugars_g: null, salt_g: 0.1 } });
    expect(assess(choc, needs(["gout"])).status).toBe("insufficient");
  });
});

describe("S3: full-sugar drinks aren't rated Good for everyone", () => {
  it("Pepsi's general rating is at most Fair", () => {
    expect(generalLabel(generalScore(pepsi), pepsi)).not.toBe("Good");
  });
  it("a low-sugar drink can still be Good", () => {
    const water = { ...pepsi, name: "Lemon soda zero", ingredients: ["carbonated water", "citric acid"], nutr: { ...pepsi.nutr, sugars_g: 0.5, energy_kcal: 3 } };
    expect(generalLabel(generalScore(water), water)).toBe("Good");
  });
});

describe("S4: one reason per finding", () => {
  it("Pepsi lists caffeine once", () => {
    const text = assess(pepsi, needs(["hypertension"])).evidence.map((e) => e.text);
    expect(text.filter((t) => /caffeine/i.test(t) && /^(Contains|Likely contains)/.test(t)).length).toBe(1);
  });
  it("the gelatine reason says why", () => {
    const bears = product({ name: "Gold Bears Juicy", categoryId: "confectionery", ingredients: [], nutr: { energy_kcal: null, fat_g: null, saturates_g: null, sugars_g: null, salt_g: null } });
    const text = assess(bears, needs(["halal"])).evidence.map((e) => e.text).join(" ");
    expect(text).toMatch(/gummy and jelly sweets such as “Gold Bears Juicy” are usually made with it/);
  });
});

describe("S2: the summary line agrees with the concern", () => {
  it("says 'saturated fat very high' for the margarine", () => {
    const text = assess(vitality, D).evidence.map((e) => e.text);
    expect(text).toContain("High cholesterol: saturated fat very high.");
    expect(text.join(" ")).not.toMatch(/saturated fat medium/);
  });
});

describe("Retest 4: the intake estimate never crashes on a partial product", () => {
  it("a food recorded at 0 kcal, with no name or category, gives an estimate", async () => {
    const { estimateIntake } = await import("../src");
    const partial = { kind: "food", packSize: 100, nutr: { energy_kcal: 0, fat_g: 0, saturates_g: 0, sugars_g: 0, salt_g: 0 } } as unknown as Product;
    expect(() => estimateIntake(partial, 100)).not.toThrow();
  });
});
