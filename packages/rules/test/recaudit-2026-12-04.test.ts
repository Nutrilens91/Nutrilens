import { describe, expect, it } from "vitest";
import { assess, DEFAULT_RULES, matchLabel, plausibilityIssues, recommend, UNSCORED_MIN_SCORE, type ConditionId, type HealthNeeds, type Product } from "../src";

/**
 * Recommendation audit of 2026-12-04 (rules 2026.12.1). Every option the result page served for
 * the 293 live products and 37 profiles was checked against the data behind it. Each case below
 * is one that was really served; the values are the ones on record.
 */
const needs = (conditions: ConditionId[] = [], sensitivities: string[] = []): HealthNeeds => ({ conditions, sensitivities }) as unknown as HealthNeeds;
const NONE = needs();

const product = (o: Partial<Product>): Product => ({
  id: "p",
  name: "Test product",
  brand: "Test",
  categoryId: "test",
  categoryName: "Test",
  kind: "food",
  packSize: 500,
  verified: false,
  trust: "auto_checked",
  origin: "nigeria",
  completeness: 5,
  ingredients: ["Rice"],
  mayContain: "",
  nutr: { energy_kcal: 100, fat_g: 1, saturates_g: 0.5, sugars_g: 1, salt_g: 0.1 },
  ...o,
});
const drink = (o: Partial<Product>): Product => product({ kind: "drink", categoryId: "soft-drinks", categoryName: "Soft drinks", packSize: 350, ...o });
const NO_PANEL = { energy_kcal: null, fat_g: null, saturates_g: null, sugars_g: null, salt_g: null };

const cokeZero = drink({
  id: "zero",
  name: "Zero Sugar Carbonated Soft Drink",
  brand: "Coca-Cola",
  ingredients: ["Carbonated Water", "Colourant (Caramel)", "Acidulants (Phosphoric Acid, Sodium Citrate)", "Non-nutritive sweetners (Aspartame, Acesulfame-K)", "Cola Flavour", "Caffeine"],
  nutr: NO_PANEL,
});
const coke = drink({
  id: "coke",
  name: "Original Taste",
  brand: "Coca-Cola",
  ingredients: ["Carbonated water", "Sugar", "Caramel", "Phosphoric acid", "Caffeine"],
  nutr: { energy_kcal: 44, fat_g: 0, saturates_g: 0, sugars_g: 10.6, salt_g: 0.02 },
});
const pepsi = drink({ ...coke, id: "pepsi", name: "Pepsi Cola", brand: "Pepsi", nutr: { ...coke.nutr, salt_g: 0.01 } });
const lowSugar = drink({
  id: "low",
  name: "Lemon Drink",
  brand: "Zest",
  ingredients: ["Carbonated water", "Lemon juice", "Sugar"],
  nutr: { energy_kcal: 9, fat_g: 0, saturates_g: 0, sugars_g: 2, salt_g: 0.02 },
});

const ids = (r: ReturnType<typeof recommend>) => [...r.verified, ...r.unverified].map((a) => a.product.id);

describe("a scanned product with no score", () => {
  it("Coca-Cola Zero Sugar with no panel on record is not offered Coca-Cola Original or Pepsi", () => {
    expect(assess(cokeZero, NONE).score).toBeNull();
    expect(assess(coke, NONE).score).toBe(70);
    const rec = recommend(cokeZero, [coke, pepsi], NONE);
    expect(ids(rec)).toEqual([]);
    expect(rec.empty).toBe("none_good_enough");
    expect(rec.nearMatches).toEqual([]);
  });

  it("is offered a Good match of the category, and only that", () => {
    expect(ids(recommend(cokeZero, [coke, pepsi, lowSugar], NONE))).toEqual(["low"]);
  });

  it("the bar is a Good match for a food too: a Moderate one isn't shown beside nothing", () => {
    const scanned = product({ id: "s", nutr: NO_PANEL });
    const moderate = product({ id: "m", nutr: { energy_kcal: 300, fat_g: 10, saturates_g: 3, sugars_g: 12, salt_g: 0.8 } });
    const good = product({ id: "g" });
    const score = assess(moderate, NONE).score ?? 0;
    expect(score).toBeGreaterThanOrEqual(50);
    expect(score).toBeLessThan(UNSCORED_MIN_SCORE);
    expect(ids(recommend(scanned, [moderate, good], NONE))).toEqual(["g"]);
  });

  it("Not suitable for an allergy: the same bar, and a sugary drink never 'passes your checks'", () => {
    const milkDrink = drink({ id: "milk", name: "Milk Drink", ingredients: ["Water", "Skimmed milk powder", "Sugar"], nutr: { energy_kcal: 50, fat_g: 1, saturates_g: 0.6, sugars_g: 7, salt_g: 0.1 } });
    const milk = needs([], ["milk"]);
    expect(assess(milkDrink, milk).status).toBe("not_suitable");
    const rec = recommend(milkDrink, [coke, lowSugar], milk);
    expect(ids(rec)).toEqual(["low"]);
    // With only the cola to offer: nothing, not even as a near match.
    const none = recommend(milkDrink, [coke], milk);
    expect(ids(none)).toEqual([]);
    expect(none.nearMatches).toEqual([]);
  });

  it("a scored product is still offered a Moderate match that beats it by the margin", () => {
    const poor = product({ id: "s", nutr: { energy_kcal: 500, fat_g: 30, saturates_g: 12, sugars_g: 30, salt_g: 1.4 } });
    const moderate = product({ id: "m", nutr: { energy_kcal: 300, fat_g: 10, saturates_g: 3, sugars_g: 12, salt_g: 0.8 } });
    expect(ids(recommend(poor, [moderate], NONE))).toEqual(["m"]);
  });
});

describe("a drink with no sugar value", () => {
  const capriSun = drink({
    id: "capri",
    name: "200ML Orange Fruit Drink",
    brand: "Capri-Sun",
    categoryId: "juice-drinks",
    categoryName: "Juice drinks",
    packSize: 200,
    ingredients: ["Water", "sugar", "orange Juice from concentrate (14.1%)", "natural orange flavouring", "ascorbic acid", "citric acid"],
    nutr: { energy_kcal: 52, fat_g: 0.03, saturates_g: 0.01, sugars_g: null, salt_g: 0 },
    carbs_g: 12.6,
  });

  // Rules 2026.12.5: it is rated again, but the ingredient list stands in for the missing value.
  it("is rated as high in sugar, at most Poor, when sugar is among its first ingredients (it scored 100 on fat, saturates and salt)", () => {
    const a = assess(capriSun, NONE);
    expect(matchLabel(a)).toBe("Poor match");
    expect(a.score).toBe(45);
    const texts = a.evidence.map((e) => e.text);
    expect(texts).toContain("No sugar value on record, so it was left out of the score.");
    expect(texts).toContain("No sugar value on record, and sugar is ingredient number 2: it is rated as high in sugar.");
  });

  it("is at most Fair with no sugar among its first ingredients, and has no score for someone with diabetes", () => {
    const zero = { ...capriSun, id: "zero", ingredients: ["Water", "orange Juice from concentrate (14.1%)", "sweetener"] };
    expect(assess(zero, NONE).score).toBe(70);
    const d = assess(zero, needs(["diabetes"]));
    expect(d.score).toBeNull();
    expect(d.evidence.map((e) => e.text)).toContain("No sugar value on record, and this score depends on it.");
  });

  it("is never an option", () => {
    const fiveAlive = drink({ id: "five", categoryId: "juice-drinks", name: "Citrus Fruit Drink", ingredients: ["Water", "Sugar", "Orange juice"], nutr: { energy_kcal: 48, fat_g: 0, saturates_g: 0, sugars_g: 11.27, salt_g: 0.02 } });
    for (const n of [NONE, needs(["hypertension"]), needs([], ["peanut"])]) expect(ids(recommend(fiveAlive, [capriSun], n))).toEqual([]);
  });

  it("a food with one value missing is still scored on the rest", () => {
    expect(assess(product({ nutr: { energy_kcal: null, fat_g: 8, saturates_g: 1.5, sugars_g: 1.1, salt_g: 0.3 } }), NONE).score).not.toBeNull();
    // Salt and sugar were the exception in rules 2026.12.4 (no rating). Since 2026.12.5 they are
    // left out like any other value, and the rating is at most Fair; with both missing, no rating.
    expect(assess(product({ nutr: { energy_kcal: 359, fat_g: 8, saturates_g: 1.5, sugars_g: 1.1, salt_g: null } }), NONE).score).toBe(70);
    expect(assess(product({ nutr: { energy_kcal: 359, fat_g: 8, saturates_g: 1.5, sugars_g: null, salt_g: null } }), NONE).score).toBeNull();
  });

  it("plain water with nothing on record is still a Good match", () => {
    const water = drink({ id: "w", name: "Table Water", categoryId: "water", categoryName: "Water", ingredients: ["Water"], nutr: NO_PANEL });
    expect(assess(water, NONE).score).toBe(100);
  });

  it("a liquid that is nearly all fat isn't blocked by its missing sugar (Retest 3 S2 still holds)", () => {
    const cream = drink({ id: "cream", name: "Cooking Cream", categoryId: "milk", categoryName: "Milk", ingredients: ["Cream"], nutr: { energy_kcal: 230, fat_g: 24, saturates_g: 15, sugars_g: null, salt_g: 0.1 } });
    const a = assess(cream, NONE);
    expect(a.score).not.toBeNull();
    expect(a.evidence.some((e) => e.code === "missing_blocking")).toBe(false);
  });
});

describe("values that can't be right in a recommended product", () => {
  const chinChin = product({
    id: "chin",
    name: "Chin Chinn",
    categoryId: "snacks",
    categoryName: "Snacks",
    trust: "community",
    ingredients: ["Wheat Flour", "Margarine", "Egg", "Sugar", "Salt", "Nutmeg"],
    nutr: { energy_kcal: 510, fat_g: 24, saturates_g: 0, sugars_g: 20, salt_g: 0.03 },
    carbs_g: 60,
  });

  it("0 g saturated fat next to 24 g of fat is a blank: no marks for it, and the result says so", () => {
    const a = assess(chinChin, NONE);
    expect(a.evidence.map((e) => e.text)).toContain("Saturated fat is recorded as 0 next to 24 g of fat, which can't be right: every fat has some. Treated as not on the label.");
    expect(a.evidence.some((e) => e.code === "missing" && /saturated fat/.test(e.text))).toBe(true);
    // 67 before, with full marks for saturated fat.
    expect(a.score).toBeLessThan(60);
  });

  it("with high cholesterol, where saturated fat decides, there is no score at all", () => {
    expect(matchLabel(assess(chinChin, needs(["cholesterol"])))).toBe("Not enough data");
  });

  it("a real 0 stays: no fat, no saturated fat; and a pack staff checked keeps its values", () => {
    expect(assess(product({ nutr: { energy_kcal: 350, fat_g: 0.4, saturates_g: 0, sugars_g: 2, salt_g: 0.1 } }), NONE).evidence.some((e) => /Saturated fat is recorded as 0/.test(e.text))).toBe(false);
    expect(assess({ ...chinChin, trust: "pack_checked", verified: true }, NONE).score).toBe(67);
  });

  const hotChocolate = product({
    id: "hot",
    name: "Instant Hot Chocolate",
    brand: "Stockwell",
    categoryId: "chocolate-drinks",
    categoryName: "Chocolate drinks",
    ingredients: ["Maltodextrin", "Whey Powder (Milk)", "Sugar", "Fat reduced Cocoa powder"],
    nutr: { energy_kcal: 47, fat_g: 0.3, saturates_g: 0.2, sugars_g: 5.4, salt_g: 0.09 },
    carbs_g: 10.2,
  });
  const milo = product({
    id: "milo",
    name: "Milo",
    brand: "Nestlé",
    categoryId: "chocolate-drinks",
    categoryName: "Chocolate drinks",
    ingredients: ["Malt extract", "Sugar", "Skimmed milk powder", "Cocoa"],
    nutr: { energy_kcal: 400, fat_g: 9.5, saturates_g: 4.9, sugars_g: 52.7, salt_g: 0.31 },
    carbs_g: 65,
  });

  it("a chocolate drink powder at 47 kcal per 100 g (an 'as prepared' panel) is Data under review", () => {
    expect(plausibilityIssues(hotChocolate)[0]).toMatch(/^Calories \(47 kcal per 100 g\) are outside what chocolate drinks has \(about 300–560\)/);
    expect(matchLabel(assess(hotChocolate, NONE))).toBe("Data under review");
    expect(plausibilityIssues(milo)).toEqual([]);
  });

  it("so it is no longer the option for Milo ('89% less sugar per 100 g')", () => {
    expect(ids(recommend(milo, [hotChocolate], NONE))).toEqual([]);
  });

  it("a ready-to-drink chocolate drink (per 100 ml) is not held to the powder range", () => {
    const rtd = product({ ...hotChocolate, id: "rtd", kind: "drink", nutr: { energy_kcal: 62, fat_g: 1.5, saturates_g: 1, sugars_g: 8, salt_g: 0.1 } });
    expect(plausibilityIssues(rtd)).toEqual([]);
  });
});

describe("reasons", () => {
  const semolina = product({ id: "sem", categoryId: "breakfast-cereals", categoryName: "Breakfast cereals", name: "Oat Flakes", ingredients: ["Oats"], nutr: { energy_kcal: 333, fat_g: 0.5, saturates_g: 0.14, sugars_g: 0.27, salt_g: 0.01 }, carbs_g: 75, fibre_g: 4 });
  // Kellogg's Corn Flakes as recorded: one 200 g serving's values stored as per 100 g.
  const underReview = product({
    id: "flakes",
    name: "Corn Flakes",
    categoryId: "breakfast-cereals",
    categoryName: "Breakfast cereals",
    servingSize: 200,
    ingredients: ["Maize (Corn) Grits", "Sugar", "Salt"],
    nutr: { energy_kcal: 185, fat_g: 0.2, saturates_g: 0.1, sugars_g: 5, salt_g: 0.07 },
    carbs_g: 42.2,
    fibre_g: 1,
  });

  it("no '95% less sugar' against values that are themselves under review", () => {
    expect(assess(underReview, NONE).underReview).toBe(true);
    const [alt] = recommend(underReview, [semolina], NONE).unverified;
    expect(alt?.product.id).toBe("sem");
    expect(alt?.reasons.join(" | ")).not.toMatch(/% less|More fibre/);
    expect(alt?.reasons[0]).toBe("Low sugar: 0.27 g per 100 g");
  });

  it("comparisons stay when the scanned values can be trusted", () => {
    const flakes = product({ ...underReview, servingSize: 30, nutr: { energy_kcal: 369, fat_g: 0.4, saturates_g: 0.2, sugars_g: 30, salt_g: 1.6 }, carbs_g: 84 });
    expect(recommend(flakes, [semolina], NONE).unverified[0]?.reasons[0]).toMatch(/^\d+% less /);
  });

  it("a drink with no fat in it is never recommended for being low in fat", () => {
    const rec = recommend(cokeZero, [lowSugar], NONE);
    const reasons = rec.unverified[0]?.reasons ?? [];
    expect(reasons).toEqual(["Low sugar: 2 g per 100 ml", "Low salt: 0.02 g per 100 ml"]);
  });

  it("a milk drink can still be low in fat", () => {
    const scanned = drink({ id: "s", categoryId: "milk", name: "Milk Drink", nutr: NO_PANEL });
    const skimmed = drink({ id: "sk", categoryId: "milk", name: "Skimmed Milk", ingredients: ["Skimmed milk"], nutr: { energy_kcal: 35, fat_g: 0.5, saturates_g: 0.3, sugars_g: 2.4, salt_g: 0.1 } });
    expect(recommend(scanned, [skimmed], NONE).unverified[0]?.reasons).toContain("Low fat: 0.5 g per 100 ml");
  });
});

it("is rules version 2026.12.1 or later", () => {
  const [y, m, n] = DEFAULT_RULES.version.split(".").map(Number) as [number, number, number];
  expect(y * 10000 + m * 100 + n).toBeGreaterThanOrEqual(20261201);
});
