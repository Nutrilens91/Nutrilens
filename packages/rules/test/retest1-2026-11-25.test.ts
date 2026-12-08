import { describe, expect, it } from "vitest";
import { assess, lookFor, matchLabel, plausibilityIssues, type ConditionId, type HealthNeeds, type Product } from "../src";

/**
 * "Pending issues: fix list after Retest 1" (2026-11-25). Profiles as in the Retest 2 checklist.
 */
const needs = (conditions: ConditionId[], sensitivities: string[] = []): HealthNeeds => ({ conditions, sensitivities }) as unknown as HealthNeeds;
const A = needs(["diabetes", "hypertension"], ["soy"]);
const B = needs(["kidney", "pregnancy", "halal"]);
const C = needs(["sickle_cell", "g6pd", "vegetarian"], ["peanut"]);
const D = needs(["cholesterol", "heart", "gout", "ibs"]);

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
const drink = (o: Partial<Product>) =>
  product({ kind: "drink", categoryId: "soft-drinks", packSize: 330, nutr: { energy_kcal: 40, fat_g: 0, saturates_g: 0, sugars_g: 10, salt_g: 0.01 }, ...o });

describe("N1, P3-03, P3-14, P2-12: alcoholic drinks", () => {
  const beer = (name: string) => drink({ name, categoryId: "alcohol", ingredients: [] });
  for (const name of ["Ogogwu Bitter", "Beer", "Radler", "Tempranillo 2015"])
    it(`${name}: Not suitable for profile B, naming the condition`, () => {
      const a = assess(beer(name), B);
      expect(matchLabel(a)).toBe("Not suitable");
      expect(a.evidence.map((e) => e.text).join(" ")).toMatch(/Your health profile includes pregnancy, so this isn't suitable for you/);
      expect(a.evidence.map((e) => e.text).join(" ")).toMatch(/Your health profile includes halal, so this isn't suitable for you/);
    });

  it("everyone sees an alcohol warning, with the ABV when known", () => {
    const a = assess(drink({ name: "Lager", categoryId: "alcohol", extra: { alcohol_abv: 5 } }), needs([]));
    expect(a.status).toBe("not_assessed");
    expect(a.evidence[0]?.text).toMatch(/^Alcoholic drink \(5% alcohol by volume\)/);
  });

  it("gout and fatty liver too", () => {
    expect(assess(beer("Stout"), needs(["gout"])).status).toBe("not_suitable");
    expect(assess(beer("Stout"), needs(["fatty_liver"])).status).toBe("not_suitable");
  });

  it("halal: gelatine (E441) is Not suitable", () => {
    expect(assess(product({ ingredients: ["Sugar", "Glucose syrup", "Gelling agent (E441)"] }), B).status).toBe("not_suitable");
  });
});

describe("N2: the name and category count when there's no ingredient list", () => {
  for (const name of ["Peanut Butter Creamy", "ELEX PEANUT LARGE 510G", "Nutzy peanuts", "Peanut Burger"])
    it(`${name} is Not suitable for a peanut allergy, saying why`, () => {
      const a = assess(product({ name, ingredients: [] }), C);
      expect(matchLabel(a)).toBe("Not suitable");
      expect(a.evidence.some((e) => /^Your health profile says you have a peanut allergy\. This product likely contains peanut \(the name says/.test(e.text))).toBe(true);
    });

  it("sardines are Not suitable for a vegetarian", () => {
    expect(assess(product({ name: "Sardines in vegetable oil", categoryId: "canned-fish", ingredients: [] }), C).status).toBe("not_suitable");
  });

  it("energy drinks raise a caffeine reason for sickle cell and pregnancy", () => {
    const energy = drink({ name: "Fearless Energy Drink", categoryId: "energy-drinks", ingredients: [] });
    expect(assess(energy, C).evidence.some((e) => /caffeine/i.test(e.text) && e.code === "ingredient")).toBe(true);
    const preg = assess(energy, needs(["pregnancy"]));
    expect(preg.evidence.some((e) => /Likely contains caffeine/.test(e.text))).toBe(true);
  });

  it("a name never clears anything: 'Peanut-free' isn't peanut, and finding nothing changes nothing", () => {
    expect(assess(product({ name: "Peanut-free cookies", ingredients: [] }), C).evidence.some((e) => /Likely contains peanut/.test(e.text))).toBe(false);
    expect(matchLabel(assess(product({ name: "Biscuits", ingredients: [] }), C))).toBe("Not enough data");
  });
});

describe("P3-15: meat and fish names for vegetarians", () => {
  it("Kari Ayam (Curry Chicken) Noodles is Not suitable even with an ingredient list that doesn't say chicken", () => {
    const kari = product({ name: "Kari Ayam (Curry Chicken) Noodles", ingredients: ["Wheat flour", "Palm oil", "Salt", "Flavour enhancer (E621)"] });
    expect(assess(kari, C).status).toBe("not_suitable");
    expect(assess(kari, needs(["vegan"])).status).toBe("not_suitable");
  });
});

describe("N3, P2-18: implausible values and carbohydrate per serving", () => {
  it("corn flakes at 185 kcal with a 200 g serving is Data under review", () => {
    const flakes = product({ name: "Corn Flakes", categoryId: "breakfast-cereals", categoryName: "Breakfast cereals", carbs_g: 42.2, servingSize: 200, nutr: { energy_kcal: 185, fat_g: 0.9, saturates_g: 0.2, sugars_g: 8, salt_g: 1.1 } });
    expect(plausibilityIssues(flakes).length).toBeGreaterThanOrEqual(2);
    expect(matchLabel(assess(flakes, A))).toBe("Data under review");
  });

  it("over 30 g of carbohydrate in one serving is never a Good match for diabetes", () => {
    const flakes = product({ name: "Corn Flakes", categoryId: "breakfast-cereals", carbs_g: 84, servingSize: 40, nutr: { energy_kcal: 378, fat_g: 0.9, saturates_g: 0.2, sugars_g: 4, salt_g: 0.3 } });
    const a = assess(flakes, needs(["diabetes"]));
    expect(matchLabel(a)).not.toBe("Good match");
    const rice = product({ name: "Rice cakes", categoryId: "snacks", packSize: 1000, carbs_g: 40, servingSize: 90, nutr: { energy_kcal: 380, fat_g: 3, saturates_g: 0.5, sugars_g: 1, salt_g: 0.2 } });
    const r = assess(rice, needs(["diabetes"]));
    expect(r.evidence.some((e) => /High carbohydrate per serving: about 36 g/.test(e.text))).toBe(true);
    expect(matchLabel(r)).not.toBe("Good match");
  });
});

describe("P2-09: sweeteners are noted", () => {
  it("Fanta's acesulfame K and sucralose show a sweetener note for diabetes", () => {
    const fanta = drink({ name: "Fanta Orange", ingredients: ["Carbonated water", "Sugar", "Acesulfame K", "Sucralose"] });
    expect(assess(fanta, A).evidence.some((e) => /non-sugar sweetener/.test(e.text))).toBe(true);
  });
});

describe("P0-09 leftover: per-portion targets", () => {
  it("the tip for seasoning cubes is per cube", () => {
    const maggi = product({ name: "Maggi Star", categoryId: "seasoning-cubes", nutr: { energy_kcal: 125, fat_g: 0.5, saturates_g: 0.2, sugars_g: 1, salt_g: 62.5 } });
    expect(lookFor(maggi, needs(["hypertension"]))[0]?.text).toBe("Salt: look for 0.3 g or less in one cube (4 g) (this one has about 2.5 g).");
  });
});

describe("Phase E: every condition with a product that triggers it", () => {
  const cases: [string, HealthNeeds, Partial<Product>, RegExp, string?][] = [
    ["prediabetes: sugary malt", needs(["prediabetes"]), { kind: "drink", categoryId: "malt-drinks", nutr: { energy_kcal: 60, fat_g: 0, saturates_g: 0, sugars_g: 12, salt_g: 0.05 } }, /High sugar/],
    ["type 1: carbohydrate per serving first", needs(["diabetes_t1"]), { carbs_g: 60, packSize: 70 }, /^Carbohydrate: about 42 g in one pack/],
    ["breastfeeding: beer", needs(["breastfeeding"]), { categoryId: "alcohol", ingredients: [] }, /breast milk/, "not_suitable"],
    ["infants: honey", needs(["infant"]), { ingredients: ["Oats", "Honey"] }, /botulism/, "caution"],
    ["ulcer: spicy noodles", needs(["ulcer"]), { ingredients: ["Noodles", "Chilli powder"] }, /ulcer pain/],
    ["reflux: cola", needs(["gerd"]), { kind: "drink", ingredients: ["Carbonated water", "Sugar", "Caffeine"], nutr: { energy_kcal: 42, fat_g: 0, saturates_g: 0, sugars_g: 10.6, salt_g: 0.01 } }, /reflux/],
    ["gout: beer by name", D, { name: "Star Lager Beer", kind: "drink", ingredients: [] }, /uric acid/],
    ["IBS: sorbitol sweet", D, { ingredients: ["Sorbitol", "Gum base"] }, /FODMAP/, "caution"],
    ["anaemia: fortified cereal", needs(["anaemia"]), { extra: { iron_mg: 8 } }, /A source of iron/],
    ["elderly: salty snack", needs(["elderly"]), { nutr: { energy_kcal: 500, fat_g: 30, saturates_g: 3, sugars_g: 2, salt_g: 2 } }, /High salt/],
    ["vegan: milk chocolate", needs(["vegan"]), { ingredients: ["Sugar", "Cocoa butter", "Whole milk powder"] }, /Not vegan/, "not_suitable"],
    ["low carb: noodles", needs(["low_carb"]), { carbs_g: 62, packSize: 70 }, /High carbohydrate/],
    ["cholesterol: margarine with hydrogenated oil", D, { categoryId: "spreads", ingredients: ["Vegetable oils", "Partially hydrogenated palm oil", "Water", "Salt"], nutr: { energy_kcal: 720, fat_g: 80, saturates_g: 30, sugars_g: 0.5, salt_g: 1.2 } }, /trans fat/],
    ["heart: salty noodles", needs(["heart"]), { nutr: { energy_kcal: 460, fat_g: 18, saturates_g: 8, sugars_g: 3, salt_g: 2.8 } }, /High salt/],
    ["weight: calories per serving", needs(["weight"]), { packSize: 70, nutr: { energy_kcal: 460, fat_g: 18, saturates_g: 8, sugars_g: 3, salt_g: 2.8 } }, /kcal in one pack/],
    ["fatty liver: fructose syrup", needs(["fatty_liver"]), { ingredients: ["Water", "Glucose-fructose syrup"] }, /liver fat/],
  ];
  for (const [label, n, o, re, status] of cases)
    it(label, () => {
      const a = assess(product(o), n);
      expect(a.evidence.map((e) => e.text).join(" | ")).toMatch(re);
      if (status) expect(a.status).toBe(status);
    });
});

describe("Retest 1 replay: sugary drinks are never a Good match with diabetes", () => {
  it("Coca-Cola (10.6 g per 100 ml, 330 ml) is Not suitable; Fanta (4.1 g) at most Moderate", () => {
    const coke = drink({ name: "Coca-Cola Original Taste", ingredients: ["Carbonated water", "Sugar", "Caffeine"], nutr: { energy_kcal: 42, fat_g: 0, saturates_g: 0, sugars_g: 10.6, salt_g: 0.01 } });
    const c = assess(coke, A);
    // Fix list 2026-11-28 P1-1: Not suitable, not Poor.
    expect(matchLabel(c)).toBe("Not suitable");
    expect(c.evidence.some((e) => /sugary drink isn't suitable for you: 10\.6 g of sugar per 100 ml, about 35 g in one pack \(330 ml\)/.test(e.text))).toBe(true);
    const fanta = drink({ name: "Fanta Orange", nutr: { energy_kcal: 18, fat_g: 0, saturates_g: 0, sugars_g: 4.1, salt_g: 0.02 } });
    expect(assess(fanta, A).score).toBeLessThanOrEqual(70);
    // Plain water is still a Good match.
    const water = drink({ name: "Table water", categoryId: "water", ingredients: ["Water"], nutr: { energy_kcal: 0, fat_g: 0, saturates_g: 0, sugars_g: 0, salt_g: 0 } });
    expect(matchLabel(assess(water, A))).toBe("Good match");
  });
});

describe("Retest 2", () => {
  it("R1: Smoov's 0 g sugar with sugar first is Data under review, never an option", () => {
    const smoov = drink({ id: "smoov", name: "Smoov", brand: "La Casera", ingredients: ["Sugar", "Water", "Orange juice"], carbs_g: 8.5, nutr: { energy_kcal: 35, fat_g: 0, saturates_g: 0, sugars_g: 0, salt_g: 0.01 } });
    const a = assess(smoov, A);
    expect(matchLabel(a)).toBe("Data under review");
    expect(a.evidence.some((e) => /sugar is ingredient number 1/.test(e.text))).toBe(true);
  });

  it("R3: malt drinks for gout, margarine for cholesterol, gummy sweets for halal and vegetarian", () => {
    const malta = drink({ name: "Malta Guinness", categoryId: "malt-drinks", ingredients: [], nutr: { energy_kcal: 60, fat_g: 0, saturates_g: 0, sugars_g: 10, salt_g: 0.02 } });
    const g = assess(malta, needs(["gout"]));
    expect(matchLabel(g)).not.toBe("Good match");
    expect(g.evidence.some((e) => /Likely contains malt/.test(e.text))).toBe(true);
    const kings = product({ name: "Kings Cooking Margarine", categoryId: "spreads", ingredients: [], nutr: { energy_kcal: null, fat_g: null, saturates_g: null, sugars_g: null, salt_g: null } });
    const k = assess(kings, needs(["cholesterol"]));
    expect(matchLabel(k)).toBe("Caution");
    expect(k.evidence.some((e) => /trans fat/.test(e.text))).toBe(true);
    const bears = product({ name: "Haribo Gold Bears", categoryId: "confectionery", ingredients: [] });
    expect(assess(bears, needs(["halal"])).status).toBe("not_suitable");
    expect(assess(bears, needs(["vegetarian"])).status).toBe("not_suitable");
  });

  it("R4: the fluid-limit note mentions dialysis only with kidney disease", () => {
    const m = drink({ name: "Malt drink" });
    expect(assess(m, needs(["heart"])).evidence.some((e) => /dialysis/.test(e.text))).toBe(false);
    expect(assess(m, needs(["kidney"])).evidence.some((e) => /dialysis/.test(e.text))).toBe(true);
  });

  it("R6: an alcoholic drink that is Not suitable doesn't also say it isn't rated as if that were the verdict", () => {
    const a = assess(drink({ name: "Stout", categoryId: "alcohol", ingredients: [] }), B);
    expect(a.evidence.some((e) => /^NutriLens doesn't rate/.test(e.text))).toBe(false);
    expect(a.evidence.some((e) => /There's no score/.test(e.text))).toBe(true);
  });
});

describe("Retest 2 R3: name inference stays condition-specific", () => {
  it("a margarine isn't Caution for someone with no conditions", () => {
    const marg = product({ name: "Golden Penny Margarine", categoryId: "spreads", nutr: { energy_kcal: 700, fat_g: 80, saturates_g: 30, sugars_g: 0.5, salt_g: 1.2 } });
    expect(assess(marg, needs([])).status).toBe("scored");
  });
});
