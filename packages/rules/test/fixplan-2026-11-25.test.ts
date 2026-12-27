import { describe, expect, it } from "vitest";
import {
  assess,
  clearImplausibleZeros,
  hasNigerianBarcode,
  isNafdacNumber,
  matchLabel,
  originOf,
  plausibilityIssues,
  recommend,
  type ConditionId,
  type HealthNeeds,
  type Product,
} from "../src";

/**
 * Fix plan "Bugs and gaps by phase" (audit of 2026-11-25, profile: high blood pressure,
 * diabetes, soy allergy). One test per item the rules engine owns, using the audit's products.
 */

const needs = (...conditions: ConditionId[]): HealthNeeds => ({ conditions, sensitivities: [] });
const AUDIT: HealthNeeds = { conditions: ["hypertension", "diabetes"], sensitivities: ["soy"] };
const NO: HealthNeeds = { conditions: [], sensitivities: [] };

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
  completeness: 6,
  ingredients: ["Rice"],
  mayContain: "",
  nutr: { energy_kcal: 100, fat_g: 1, saturates_g: 0.5, sugars_g: 1, salt_g: 0.1 },
  ...o,
});

const drink = (o: Partial<Product>): Product =>
  product({
    kind: "drink",
    categoryId: "soft-drinks",
    categoryName: "Soft drinks",
    packSize: 1000,
    ingredients: ["Carbonated water", "Sugar", "Flavourings"],
    nutr: { energy_kcal: 40, fat_g: 0, saturates_g: 0, sugars_g: 10, salt_g: 0.01 },
    ...o,
  });

const fanta = drink({
  id: "off-40822938",
  name: "Fanta Orange",
  brand: "Fanta",
  origin: "unconfirmed",
  ingredients: ["Carbonated water", "Orange juice from concentrate (5%)", "Sugar", "Citric acid", "Acesulfame K", "Sucralose", "Natural orange flavouring"],
  carbs_g: 4.1,
  nutr: { energy_kcal: 18, fat_g: 0, saturates_g: 0, sugars_g: 4.1, salt_g: 0.02 },
});

describe("P0-01: records without proof of Nigerian sale", () => {
  it("knows Nigerian proof: a 615 barcode, a NAFDAC number, a Nigerian source", () => {
    expect(hasNigerianBarcode("6151100038494")).toBe(true);
    expect(hasNigerianBarcode("40822938")).toBe(false);
    expect(isNafdacNumber("A1-0123")).toBe(true);
    expect(isNafdacNumber("01-1234L")).toBe(true);
    expect(isNafdacNumber("hello")).toBe(false);
    expect(originOf({ barcode: "40822938", source: "off" })).toBe("unconfirmed");
    expect(originOf({ barcode: "40822938", nafdac: "A1-0123", source: "off" })).toBe("nigeria");
    expect(originOf({ barcode: "5449000000996", source: "foodinfo" })).toBe("nigeria");
    expect(originOf({ barcode: "5449000000996", trust: "pack_checked" })).toBe("nigeria");
  });

  it("Fanta Orange (40822938) leads with a recipe warning, kept apart from the health verdict (Retest 1 N4)", () => {
    const a = assess(fanta, AUDIT);
    expect(a.originUnconfirmed).toBe(true);
    expect(a.evidence[0]?.code).toBe("data");
    expect(a.evidence[0]?.text).toMatch(/may not be the Nigerian recipe/);
    // "Caution" is for health reasons only: plain water with no proof of origin isn't Caution.
    const water = drink({ name: "Table water", categoryId: "water", ingredients: ["Water"], nutr: { energy_kcal: 0, fat_g: 0, saturates_g: 0, sugars_g: 0, salt_g: 0 }, origin: "unconfirmed" });
    expect(assess(water, NO).status).toBe("scored");
  });

  it("a product not sold in Nigeria is never offered as an option", () => {
    const coke = drink({ id: "coke", name: "Coca-Cola", nutr: { energy_kcal: 42, fat_g: 0, saturates_g: 0, sugars_g: 10.6, salt_g: 0.01 } });
    const lemon = drink({ id: "zero", name: "Fizzy lemon", soldInNigeria: false, ingredients: ["Carbonated water", "Citric acid", "Sucralose"], nutr: { energy_kcal: 1, fat_g: 0, saturates_g: 0, sugars_g: 0, salt_g: 0.01 } });
    const r = recommend(coke, [lemon], needs("diabetes"));
    expect([...r.verified, ...r.unverified]).toEqual([]);
    expect(recommend(coke, [{ ...lemon, soldInNigeria: true }], needs("diabetes")).unverified.map((x) => x.product.id)).toEqual(["zero"]);
  });
});

describe("P0-02: options for diabetes must themselves be low in sugar", () => {
  const coke = drink({ id: "coke", name: "Coca-Cola", nutr: { energy_kcal: 42, fat_g: 0, saturates_g: 0, sugars_g: 10.6, salt_g: 0.01 } });
  const lucozade = drink({ id: "lucozade", name: "Lucozade Energy", brand: "Lucozade", nutr: { energy_kcal: 36, fat_g: 0, saturates_g: 0, sugars_g: 8.9, salt_g: 0.01 } });
  const sprite = drink({ id: "sprite", name: "Sprite", brand: "Sprite", nutr: { energy_kcal: 28, fat_g: 0, saturates_g: 0, sugars_g: 6.6, salt_g: 0.01 } });
  const zero = drink({ id: "cokezero", name: "Coca-Cola Zero", ingredients: ["Carbonated water", "Colour (caramel E150d)", "Phosphoric acid", "Sweeteners (aspartame, acesulfame K)"], nutr: { energy_kcal: 0.3, fat_g: 0, saturates_g: 0, sugars_g: 0, salt_g: 0.02 } });

  it("Lucozade (8.9 g) and Sprite (6.6 g) are not offered for Coca-Cola", () => {
    const r = recommend(coke, [lucozade, sprite], needs("diabetes"));
    expect([...r.verified, ...r.unverified].map((x) => x.product.id)).toEqual([]);
  });

  it("a low-sugar drink still is", () => {
    const r = recommend(coke, [lucozade, sprite, zero], AUDIT);
    expect([...r.verified, ...r.unverified].map((x) => x.product.id)).toEqual(["cokezero"]);
  });

  it("no option is ever rated High for sugar for a diabetic profile", () => {
    const r = recommend(coke, [lucozade, sprite, zero], needs("diabetes"));
    for (const x of [...r.verified, ...r.unverified]) expect(x.product.nutr.sugars_g!).toBeLessThanOrEqual(2.5);
  });
});

describe("P0-03 / P2-18 / P2-27: diabetes checks carbohydrate", () => {
  const indomie = product({
    id: "indomie",
    name: "Indomie Chicken Flavour cup noodles",
    categoryId: "instant-noodles",
    categoryName: "Instant noodles",
    packSize: 60,
    ingredients: ["Wheat flour", "Palm oil", "Salt", "Seasoning"],
    carbs_g: 61,
    fibre_g: 2,
    nutr: { energy_kcal: 470, fat_g: 20, saturates_g: 9, sugars_g: 3, salt_g: 2.9 },
  });

  it("noodles give a carbohydrate reason, with the amount per pack", () => {
    const a = assess(indomie, needs("diabetes"));
    const carb = a.evidence.find((e) => /carbohydrate/i.test(e.text) && e.code === "high");
    expect(carb?.text).toMatch(/High carbohydrate: 61 g per 100 g \(59 g after fibre\), about 36.6 g in one pack \(60 g\)/);
  });

  for (const [name, carbs] of [["White bread", 49], ["Spaghetti", 72], ["Semolina", 73], ["Corn flakes", 84]] as const)
    it(`${name} shows a carbohydrate reason`, () => {
      const a = assess(product({ name, carbs_g: carbs, nutr: { energy_kcal: 350, fat_g: 1.5, saturates_g: 0.3, sugars_g: 4, salt_g: 0.2 } }), needs("diabetes"));
      expect(a.evidence.some((e) => /carbohydrate/i.test(e.text))).toBe(true);
    });

  it("says by name when the carbohydrate check can't run, and isn't a Good match", () => {
    const a = assess(product({ carbs_g: null }), needs("diabetes"));
    expect(a.incomplete).toEqual(["Diabetes check incomplete: no carbohydrate value on record."]);
    expect(a.evidence.some((e) => e.text === "Diabetes check incomplete: no carbohydrate value on record.")).toBe(true);
    expect(matchLabel(a)).not.toBe("Good match");
  });

  it("type 1 diabetes leads with carbohydrate per serving", () => {
    const a = assess(indomie, needs("diabetes_t1"));
    expect(a.evidence[0]?.text).toMatch(/^Carbohydrate: about 36.6 g in one pack \(60 g\)/);
  });
});

describe("P0-04: a blank isn't a zero", () => {
  const milo = product({
    id: "milo",
    name: "Milo 3 in 1",
    categoryId: "chocolate-drinks",
    categoryName: "Chocolate and malt drinks",
    ingredients: ["Sugar", "Malt extract", "Milk powder", "Cocoa"],
    nutr: { energy_kcal: 410, fat_g: 7, saturates_g: 4, sugars_g: 43.6, salt_g: 0 },
  });

  it("Milo's salt 0 is treated as not on the label, so it is never rated Low", () => {
    const fixed = clearImplausibleZeros(milo);
    expect(fixed.product.nutr.salt_g).toBeNull();
    const a = assess(milo, needs("hypertension"));
    expect(a.evidence.some((e) => /Salt is recorded as 0/.test(e.text))).toBe(true);
    expect(a.evidence.some((e) => /No salt value on record/.test(e.text))).toBe(true);
  });

  it("works salt out of sodium when salt is 0 and sodium isn't", () => {
    const fixed = clearImplausibleZeros({ ...milo, extra: { sodium_mg: 140 } });
    expect(fixed.product.nutr.salt_g).toBe(0.35);
  });

  it("keeps a zero staff read off the pack", () => {
    expect(clearImplausibleZeros({ ...milo, trust: "pack_checked" }).product.nutr.salt_g).toBe(0);
  });

  it("keeps a zero that is believable (no salt in a soft drink)", () => {
    expect(clearImplausibleZeros(drink({ nutr: { energy_kcal: 42, fat_g: 0, saturates_g: 0, sugars_g: 10, salt_g: 0 } })).product.nutr.salt_g).toBe(0);
  });
});

describe("P0-05: values that can't be right are Data under review", () => {
  const regular = { name: "Coca-Cola Original Taste", brand: "Coca-Cola", categoryId: "soft-drinks", sugars_g: 10.6 };
  const lessSugar = drink({
    id: "off-5449000293824",
    name: "Coca Cola Original Taste Less Sugar",
    brand: "Coca-Cola",
    carbs_g: 19,
    nutr: { energy_kcal: 75, fat_g: 0, saturates_g: 0, sugars_g: 19, salt_g: 0 },
  });

  it("a 'less sugar' Coke with more sugar than the regular one", () => {
    const issues = plausibilityIssues(lessSugar, [regular]);
    expect(issues.join(" ")).toMatch(/no less than Coca-Cola Original Taste \(10.6 g\)/);
    const a = assess({ ...lessSugar, dataIssues: issues }, AUDIT);
    expect(matchLabel(a)).toBe("Data under review");
    expect(a.score).toBeNull();
    expect(a.underReview).toBe(true);
  });

  it("sugar above carbohydrate, saturates above fat, salt beyond the category", () => {
    expect(plausibilityIssues(product({ carbs_g: 4, nutr: { energy_kcal: 100, fat_g: 1, saturates_g: 0.5, sugars_g: 9, salt_g: 0.1 } }))).toHaveLength(1);
    expect(plausibilityIssues(product({ nutr: { energy_kcal: 100, fat_g: 1, saturates_g: 3, sugars_g: 1, salt_g: 0.1 } }))).toHaveLength(1);
    expect(plausibilityIssues(product({ categoryId: "chocolate-drinks", categoryName: "Chocolate drinks", nutr: { energy_kcal: 400, fat_g: 7, saturates_g: 4, sugars_g: 50, salt_g: 5.8 } }))).toHaveLength(1);
  });

  it("is never offered as an option", () => {
    const coke = drink({ id: "coke", nutr: { energy_kcal: 42, fat_g: 0, saturates_g: 0, sugars_g: 10.6, salt_g: 0.01 } });
    const bad = drink({ id: "bad", name: "Zero cola", nutr: { energy_kcal: 1, fat_g: 0, saturates_g: 0, sugars_g: 3, salt_g: 0.01 } });
    expect(recommend(coke, [bad], needs("hypertension")).empty).not.toBeNull();
  });
});

describe("P0-06: demo products are never offered", () => {
  it("a demo record isn't an option even when it would qualify", () => {
    const noodles = product({ id: "n", categoryId: "instant-noodles", nutr: { energy_kcal: 460, fat_g: 18, saturates_g: 8, sugars_g: 3, salt_g: 2.8 } });
    const demo = product({ id: "noodlesC", categoryId: "instant-noodles", brand: "Demo Grains", demo: true, verified: true, nutr: { energy_kcal: 360, fat_g: 5, saturates_g: 1.2, sugars_g: 2.5, salt_g: 0.28 } });
    const r = recommend(noodles, [demo], needs("hypertension"));
    expect(r.empty).toBe("no_candidates");
  });
});

describe("P0-08: imported allergen information is labelled", () => {
  it("says the allergen data hasn't been reviewed", () => {
    const a = assess(drink({ mayContain: "May contain nuts", allergensReviewed: false }), { conditions: [], sensitivities: ["peanut"] });
    expect(a.status).toBe("caution");
    expect(a.evidence.some((e) => /haven't reviewed yet/.test(e.text))).toBe(true);
  });
});

describe("P0-09: seasoning cubes are rated per cube", () => {
  const maggi = product({
    id: "maggi",
    name: "Maggi Star",
    categoryId: "seasoning-cubes",
    categoryName: "Seasoning cubes",
    packSize: 400,
    ingredients: ["Salt", "Monosodium glutamate", "Palm oil", "Soya", "Maize starch"],
    nutr: { energy_kcal: 125, fat_g: 0.5, saturates_g: 0.2, sugars_g: 1, salt_g: 62.5 },
  });

  it("shows salt per cube and says which portion the verdict uses", () => {
    const a = assess(maggi, needs("hypertension"));
    expect(a.portion?.label).toBe("one cube (4 g)");
    expect(
      a.evidence.some(
        (e) => e.text === "High salt: about 2.5 g in one cube (4 g) (62.5 g per 100 g). Your health profile includes high blood pressure, which is why this counts more for you.",
      ),
    ).toBe(true);
    expect(a.evidence.some((e) => /rates one cube \(4 g\), a typical portion, not 100 g/.test(e.text))).toBe(true);
  });

  it("flags sodium per cube for high blood pressure (P2-19)", () => {
    const a = assess(maggi, needs("hypertension"));
    expect(a.evidence.some((e) => /Sodium: 25,000 mg per 100 g, about 1,000 mg in one cube/.test(e.text))).toBe(true);
  });

  it("still Not suitable for a soy allergy (regression)", () => {
    const a = assess(maggi, AUDIT);
    expect(a.status).toBe("not_suitable");
    expect(a.hits).toContain("soya");
  });
});

describe("P2-20…P2-22: the rest of the label per condition", () => {
  it("kidney: potassium and phosphorus appear in the reasons", () => {
    const a = assess(product({ extra: { potassium_mg: 450, phosphorus_mg: 320 }, protein_g: 8 }), needs("kidney"));
    expect(a.evidence.some((e) => /High in potassium: 450 mg/.test(e.text))).toBe(true);
    expect(a.evidence.some((e) => /High in phosphorus: 320 mg/.test(e.text))).toBe(true);
  });

  it("kidney: says what wasn't on the label", () => {
    const a = assess(product({}), needs("kidney"));
    expect(a.incomplete?.[0]).toMatch(/^Kidney disease check incomplete: no potassium, phosphorus .* or protein value on record\.$/);
  });

  it("high cholesterol: margarine flags trans fat", () => {
    const marg = product({ categoryId: "spreads", categoryName: "Spreads", extra: { trans_fat_g: 2.5 }, nutr: { energy_kcal: 700, fat_g: 80, saturates_g: 30, sugars_g: 0.5, salt_g: 1.2 } });
    const a = assess(marg, needs("cholesterol"));
    expect(a.evidence.some((e) => /Trans fat: 2.5 g per 100 g/.test(e.text))).toBe(true);
  });
});

describe("P2-26: one verdict, reasons from every condition", () => {
  it("diabetes and high blood pressure each get a line", () => {
    const a = assess(product({ carbs_g: 60, nutr: { energy_kcal: 460, fat_g: 18, saturates_g: 8, sugars_g: 3, salt_g: 2.8 } }), AUDIT);
    const lines = a.evidence.map((e) => e.text);
    expect(lines).toContain("High blood pressure: salt high.");
    expect(lines).toContain("Diabetes: sugar low, carbohydrate high.");
  });
});

describe("P3: conditions, life stages and diets", () => {
  const sweet = product({ name: "Jelly sweets", categoryId: "confectionery", ingredients: ["Glucose syrup", "Sugar", "Gelatine", "Citric acid", "Colour (E120)"], nutr: { energy_kcal: 340, fat_g: 0.1, saturates_g: 0.1, sugars_g: 47, salt_g: 0.05 } });

  it("halal: gelatine gives Not suitable (P3-14)", () => {
    expect(assess(sweet, needs("halal")).status).toBe("not_suitable");
  });
  it("vegetarian: crayfish gives Not suitable (P3-15)", () => {
    expect(assess(product({ ingredients: ["Salt", "Crayfish powder", "Onion"] }), needs("vegetarian")).status).toBe("not_suitable");
  });
  it("vegan: milk gives Not suitable; coconut milk doesn't (P3-16)", () => {
    expect(assess(product({ ingredients: ["Sugar", "Milk powder"] }), needs("vegan")).status).toBe("not_suitable");
    expect(assess(product({ ingredients: ["Water", "Coconut milk"] }), needs("vegan")).status).toBe("scored");
  });
  it("pregnancy: caffeine and alcohol raise reasons (P3-03)", () => {
    expect(assess(drink({ ingredients: ["Water", "Sugar", "Caffeine"] }), needs("pregnancy")).status).toBe("caution");
    expect(assess(drink({ ingredients: ["Water", "Sugar", "Alcohol"] }), needs("pregnancy")).status).toBe("not_suitable");
  });
  it("G6PD deficiency: fava beans are Caution (P3-07)", () => {
    expect(assess(product({ ingredients: ["Fava beans", "Salt"] }), needs("g6pd")).status).toBe("caution");
  });
  it("gout: malt and sardines raise reasons (P3-10)", () => {
    const malt = drink({ categoryId: "malt-drinks", ingredients: ["Water", "Malted barley", "Sugar", "Hops"] });
    expect(assess(malt, needs("gout")).evidence.some((e) => /purines/.test(e.text))).toBe(true);
    expect(assess(product({ ingredients: ["Sardines", "Vegetable oil", "Salt"] }), needs("gout")).evidence.some((e) => /purines/.test(e.text))).toBe(true);
  });
  it("IBS: sorbitol is Caution (P3-11)", () => {
    expect(assess(product({ ingredients: ["Sorbitol", "Gum base"] }), needs("ibs")).status).toBe("caution");
  });
  it("peptic ulcer: spice raises a reason (P3-08)", () => {
    expect(assess(product({ ingredients: ["Rice", "Chilli pepper"] }), needs("ulcer")).evidence.some((e) => /ulcer/.test(e.text))).toBe(true);
  });
  it("babies: honey is Caution, and baby food gets age-specific notes (P3-05)", () => {
    expect(assess(product({ ingredients: ["Oats", "Honey"] }), needs("infant")).status).toBe("caution");
    const pap = product({ categoryId: "baby-food", categoryName: "Baby food", ingredients: ["Maize", "Sugar", "Milk"] });
    const a = assess(pap, needs("infant"));
    expect(a.status).toBe("scored"); // rated since rules 2026.12.6
    expect(a.evidence.some((e) => /Contains added sugar/.test(e.text))).toBe(true);
  });
  it("anaemia: an iron-rich product is a plus (P3-12)", () => {
    expect(assess(product({ extra: { iron_mg: 8 } }), needs("anaemia")).evidence.some((e) => e.code === "positive" && /iron/.test(e.text))).toBe(true);
  });
});

describe("Regression: missing ingredients never pass", () => {
  it("is Not enough data for an allergy", () => {
    expect(matchLabel(assess(product({ ingredients: [] }), AUDIT))).toBe("Not enough data");
  });
});
