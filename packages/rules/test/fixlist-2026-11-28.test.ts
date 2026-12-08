import { describe, expect, it } from "vitest";
import { assess, matchLabel, recommend, type ConditionId, type HealthNeeds, type Product } from "../src";

/**
 * Fix list for developers, 28 Nov 2026. The audit's shopper: high blood pressure, type 2
 * diabetes and a peanut allergy.
 */
const needs = (conditions: ConditionId[], sensitivities: string[] = []): HealthNeeds => ({ conditions, sensitivities }) as unknown as HealthNeeds;
const SHOPPER = needs(["hypertension", "diabetes"], ["peanut"]);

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
const drink = (o: Partial<Product>): Product => product({ kind: "drink", categoryId: "soft-drinks", categoryName: "Soft drinks", packSize: 330, ...o });
const noPanel = { energy_kcal: null, fat_g: null, saturates_g: null, sugars_g: null, salt_g: null };

const coke = drink({
  id: "coke",
  name: "Coca-Cola Original Taste",
  brand: "Coca-Cola",
  servingSize: 449,
  ingredients: ["Carbonated water", "Sugar", "Caramel", "Phosphoric acid", "Caffeine"],
  nutr: { energy_kcal: 44, fat_g: 0, saturates_g: 0, sugars_g: 10.6, salt_g: 0.02 },
});

describe("P1-1: sugary drinks with diabetes, prediabetes or weight loss", () => {
  it("Coca-Cola (47.6 g a serving) is Not suitable for diabetes, with the reason first and no score", () => {
    const a = assess(coke, needs(["diabetes"]));
    expect(matchLabel(a)).toBe("Not suitable");
    expect(a.score).toBeNull();
    expect(a.evidence[0]?.text).toMatch(/^Your health profile includes diabetes, so this sugary drink isn't suitable for you: 10\.6 g of sugar per 100 ml, about 47\.6 g in one serving \(449 ml\)/);
    expect(a.evidence.some((e) => e.code === "capped")).toBe(false);
  });

  it("never prints 'sugar medium' next to a full-sugar soft drink", () => {
    const texts = assess(coke, SHOPPER).evidence.map((e) => e.text);
    expect(texts.join(" | ")).not.toMatch(/sugar medium/);
    expect(texts).toContain("Diabetes: sugar high (a sugary drink).");
  });

  it("applies to prediabetes and weight loss too, and to 25 g in one serving below 5 g per 100 ml", () => {
    expect(matchLabel(assess(coke, needs(["prediabetes"])))).toBe("Not suitable");
    expect(assess(coke, needs(["weight"])).evidence[0]?.text).toMatch(/^Your health profile includes weight loss, so this sugary drink isn't suitable for you: .*add a lot of calories/);
    const big = drink({ name: "Lemon drink", packSize: 1000, servingSize: 600, nutr: { energy_kcal: 18, fat_g: 0, saturates_g: 0, sugars_g: 4.5, salt_g: 0.01 } });
    expect(matchLabel(assess(big, needs(["diabetes"])))).toBe("Not suitable");
  });

  it("a drink at 5 g per 100 ml or less in a small serving isn't blocked, and other profiles aren't", () => {
    const light = drink({ name: "Light lemon", servingSize: 330, nutr: { energy_kcal: 18, fat_g: 0, saturates_g: 0, sugars_g: 4.5, salt_g: 0.01 } });
    expect(matchLabel(assess(light, needs(["diabetes"])))).not.toBe("Not suitable");
    expect(matchLabel(assess(coke, needs(["hypertension"])))).not.toBe("Not suitable");
  });

  it("values under review come first: the record isn't trusted enough to say Not suitable", () => {
    const odd = drink({ name: "Cola", carbs_g: 2, nutr: { energy_kcal: 44, fat_g: 0, saturates_g: 0, sugars_g: 10.6, salt_g: 0.02 } });
    expect(matchLabel(assess(odd, needs(["diabetes"])))).toBe("Data under review");
  });

  it("an allergen still decides the verdict on a sugary drink", () => {
    const peanutDrink = drink({ name: "Groundnut drink", ingredients: ["Water", "Sugar", "Peanut paste"] });
    const a = assess(peanutDrink, SHOPPER);
    expect(a.status).toBe("not_suitable");
    expect(a.evidence.some((e) => e.code === "allergen")).toBe(true);
  });
});

describe("P0-1: logged-in people get a better option when nothing passes every check", () => {
  // Every option fails at least one of the shopper's limits (sugar over 2.5 g in a drink).
  const fanta = drink({ id: "fanta", name: "Fanta Orange", ingredients: ["Water", "Sugar", "Orange juice"], nutr: { energy_kcal: 30, fat_g: 0, saturates_g: 0, sugars_g: 4.1, salt_g: 0.02 } });
  const sprite = drink({ id: "sprite", name: "Sprite", ingredients: ["Water", "Sugar", "Citric acid"], nutr: { energy_kcal: 20, fat_g: 0, saturates_g: 0, sugars_g: 3.8, salt_g: 0.01 } });
  const peanutCola = drink({ id: "nutcola", name: "Nut cola", ingredients: ["Water", "Peanut extract"], nutr: { energy_kcal: 10, fat_g: 0, saturates_g: 0, sugars_g: 2, salt_g: 0.01 } });
  const traceCola = drink({ id: "tracecola", name: "Trace cola", ingredients: ["Water", "Sugar"], mayContain: "May contain peanuts", nutr: { energy_kcal: 10, fat_g: 0, saturates_g: 0, sugars_g: 3, salt_g: 0.01 } });

  it("Coca-Cola for the shopper: near matches labelled with why they aren't perfect", () => {
    const r = recommend(coke, [fanta, sprite, peanutCola, traceCola], SHOPPER);
    expect(r.verified).toEqual([]);
    expect(r.unverified).toEqual([]);
    expect(r.empty).toBe("none_pass_checks");
    const ids = r.nearMatches.map((x) => x.product.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.length).toBeLessThanOrEqual(3);
    for (const x of r.nearMatches) expect(x.shortfall?.length).toBeGreaterThan(0);
    expect(r.nearMatches[0]?.shortfall?.[0]).toMatch(/Still has sugar/);
  });

  it("never offers one that fails an allergy or 'may contain' check", () => {
    const r = recommend(coke, [peanutCola, traceCola], SHOPPER);
    expect(r.nearMatches).toEqual([]);
  });

  it("never offers one that isn't better than the scanned product", () => {
    const worse = drink({ id: "worse", name: "Very sweet", ingredients: ["Water", "Sugar"], nutr: { energy_kcal: 60, fat_g: 0, saturates_g: 0, sugars_g: 14, salt_g: 0.02 } });
    expect(recommend(coke, [worse], SHOPPER).nearMatches).toEqual([]);
  });

  it("no near matches when real options exist", () => {
    const zero = drink({ id: "zero", name: "Sparkling lemon", ingredients: ["Carbonated water", "Lemon juice"], nutr: { energy_kcal: 2, fat_g: 0, saturates_g: 0, sugars_g: 0.3, salt_g: 0.01 } });
    const r = recommend(coke, [zero, fanta], SHOPPER);
    expect(r.unverified.map((x) => x.product.id)).toEqual(["zero"]);
    expect(r.nearMatches).toEqual([]);
  });
});

describe("P0-1: water and unsweetened drinks as swaps for a sugary drink", () => {
  const water = drink({ id: "water", name: "Eva Table Water", categoryId: "water", categoryName: "Water", ingredients: [], nutr: noPanel });
  const diet = drink({ id: "diet", name: "Diet cola", categoryId: "soft-drinks", ingredients: ["Carbonated water", "Aspartame"], nutr: { energy_kcal: 1, fat_g: 0, saturates_g: 0, sugars_g: 0, salt_g: 0.02 } });

  it("Coca-Cola is offered plain water first, whatever its category", () => {
    const r = recommend(coke, [], SHOPPER, undefined, { swapCandidates: [diet, water] });
    expect(r.swaps.map((x) => x.product.id)).toEqual(["water"]);
    expect(r.swaps[0]?.reasons[0]).toMatch(/^Plain water: no sugar and no calories \(this drink has 10\.6 g/);
  });

  it("a sweetened 'zero' drink isn't a swap; a drink that isn't sugary gets none", () => {
    const r = recommend(coke, [], needs([]), undefined, { swapCandidates: [diet] });
    expect(r.swaps).toEqual([]);
    const light = drink({ id: "light", name: "Light", nutr: { energy_kcal: 5, fat_g: 0, saturates_g: 0, sugars_g: 1, salt_g: 0.01 } });
    expect(recommend(light, [], SHOPPER, undefined, { swapCandidates: [water] }).swaps).toEqual([]);
  });

  it("a water allergy blocks water as a swap", () => {
    const r = recommend(coke, [], needs(["diabetes"], ["water"]), undefined, { swapCandidates: [water] });
    expect(r.swaps).toEqual([]);
  });
});

describe("P1-6: per-serving values stored as per 100 g", () => {
  it("Kellogg's Corn Flakes at 185 kcal with a 200 g serving is under review, naming the likely cause", () => {
    const flakes = product({ name: "Kellogg's Corn Flakes", categoryId: "breakfast-cereals", categoryName: "Breakfast cereals", servingSize: 200, carbs_g: 42.2, nutr: { energy_kcal: 185, fat_g: 0.4, saturates_g: 0.1, sugars_g: 5, salt_g: 0.07 } });
    const a = assess(flakes, needs([]));
    expect(matchLabel(a)).toBe("Data under review");
    expect(a.evidence.some((e) => /may be for one serving \(200 g\), stored as per 100 g/.test(e.text))).toBe(true);
  });
});

describe("P1-3: the plain-water exception is explicit", () => {
  it("water with no list and no panel says it was rated as plain, unflavoured water", () => {
    const aquarina = drink({ name: "Aquarina Table Water", categoryId: "water", ingredients: [], nutr: noPanel });
    const a = assess(aquarina, needs([]));
    expect(a.score).toBe(100);
    expect(a.evidence.some((e) => e.code === "data" && /^Rated as plain, unflavoured water/.test(e.text))).toBe(true);
  });

  it("flavoured water with no panel is still Not enough data", () => {
    expect(assess(drink({ name: "Strawberry water", categoryId: "water", ingredients: [], nutr: noPanel }), needs([])).status).toBe("insufficient");
  });
});
