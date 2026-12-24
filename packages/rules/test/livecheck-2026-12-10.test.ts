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

describe("re-audit of 10 Dec 2026 (rules 2026.12.3)", () => {
  const mayo = P({
    id: "mayo2", name: "Golden Penny Mayonnaise", categoryId: "sauces", categoryName: "Sauces", kind: "food",
    ingredients: ["Soybean oil", "Water", "Egg yolk", "Vinegar", "Sugar", "Salt"],
    nutr: { energy_kcal: 750, fat_g: 81.5, saturates_g: 12.23, sugars_g: 1.5, salt_g: null },
  });
  it("the mayonnaise is Poor or unrated for a guest, never Fair", () => {
    expect(["Poor", "Not enough data"]).toContain(generalLabel(generalScore(mayo), mayo));
    const full = { ...mayo, nutr: { ...mayo.nutr, salt_g: 1.2 } };
    expect(generalLabel(generalScore(full), full)).toBe("Poor");
  });
  it("one High value on a per-portion food isn't pulled down to Poor", () => {
    const paste = P({
      id: "paste", name: "Tomato Paste", categoryId: "tomato-paste", categoryName: "Tomato paste", kind: "food",
      ingredients: ["Tomatoes", "Salt"], nutr: { energy_kcal: 80, fat_g: 0.3, saturates_g: 0.1, sugars_g: 12, salt_g: 2 },
    });
    expect(generalLabel(generalScore(paste), paste)).not.toBe("Poor");
  });

  const cube = P({
    id: "cube", name: "Maggi Star Seasoning Cube", categoryId: "seasoning-cubes", categoryName: "Seasoning cubes", kind: "food",
    ingredients: ["Iodised salt", "Sugar", "Flavour enhancers", "Corn starch", "Vegetable fat"],
    nutr: { energy_kcal: 190, fat_g: 4, saturates_g: 2, sugars_g: 14, salt_g: 0.8 },
  });
  it("a stock cube recorded at 0.8 g salt per 100 g is Data under review, not Good", () => {
    const a = assess(cube, NO_NEEDS);
    expect(a.underReview).toBe(true);
    expect(a.score).toBeNull();
        expect(assess(cube, DIABETES_BP).underReview).toBe(true);
  });
  it("and is never offered as a better option", () => {
    const other = { ...cube, id: "cube2", name: "Other Cube", nutr: { ...cube.nutr, salt_g: 55 } };
    const rec = recommend(other, [other, cube], NO_NEEDS);
    expect([...rec.verified, ...rec.unverified, ...rec.nearMatches].map((x) => x.product.id)).not.toContain("cube");
  });
  it("a cube with a believable salt value is still rated, and never Good", () => {
    const real = { ...cube, nutr: { ...cube.nutr, salt_g: 55 } };
    expect(assess(real, NO_NEEDS).underReview).toBeFalsy();
    expect(generalLabel(generalScore(real), real)).not.toBe("Good");
  });
  it("21 g (sodium entered as salt) is under review too; with no salt value it is rated as high in salt (rules 2026.12.5)", () => {
    expect(assess({ ...cube, nutr: { ...cube.nutr, salt_g: 21 } }, NO_NEEDS).underReview).toBe(true);
    const blank = { ...cube, nutr: { ...cube.nutr, salt_g: null } };
    // "Not enough data" in rules 2026.12.3 and 2026.12.4; never Fair or Good, which was the defect.
    expect(generalLabel(generalScore(blank), blank)).toBe("Poor");
    expect(assess(blank, NO_NEEDS).evidence.map((e) => e.text)).toContain("No salt value on record, and a seasoning cube is about half salt: it is rated as high in salt.");
  });
  it("salt first with under 1 g on record can't be right in any category; second is fine", () => {
    const snack = P({
      id: "nuts", name: "Salted Cashews", categoryId: "snacks", categoryName: "Snacks", kind: "food",
      ingredients: ["Cashews", "Salt"], nutr: { energy_kcal: 580, fat_g: 46, saturates_g: 8, sugars_g: 5, salt_g: 0.8 },
    });
    expect(assess(snack, NO_NEEDS).underReview).toBeFalsy();
    expect(assess({ ...snack, ingredients: ["Sea salt", "Cashews"] }, NO_NEEDS).underReview).toBe(true);
    expect(assess({ ...snack, ingredients: ["Salted butter", "Cashews"] }, NO_NEEDS).underReview).toBeFalsy();
  });
});

describe("Better, but not a perfect match: when everything in the category scores alike", () => {
  const BP: HealthNeeds = { conditions: ["hypertension", "diabetes"], sensitivities: [], customAvoid: [] };
  const cereal = (o: Partial<Product> & Pick<Product, "id" | "name" | "nutr">) =>
    P({ categoryId: "chocolate-drinks", categoryName: "Chocolate drinks", kind: "food", ingredients: ["Malt extract", "Sugar", "Cocoa", "Milk powder"], carbs_g: 65, ...o });
  const milo = cereal({ id: "milo", name: "Milo", nutr: { energy_kcal: 398, fat_g: 8, saturates_g: 3.2, sugars_g: 52.7, salt_g: 0.31 } });
  const lessSugar = cereal({ id: "less", name: "Malty Cocoa", nutr: { energy_kcal: 398, fat_g: 8, saturates_g: 3.2, sugars_g: 36, salt_g: 0.31 } });
  const lessSugarMoreSalt = cereal({ id: "salty", name: "Salty Cocoa", nutr: { energy_kcal: 398, fat_g: 8, saturates_g: 3.2, sugars_g: 36, salt_g: 1.4 } });
  const same = cereal({ id: "same", name: "Other Malt Drink", nutr: { energy_kcal: 400, fat_g: 8, saturates_g: 3.2, sugars_g: 50, salt_g: 0.31 } });
  const near = (product: Product, others: Product[], needs = BP) => recommend(product, [product, ...others], needs).nearMatches;

  it("one that is a quarter lower in sugar is shown, with what is still wrong with it", () => {
    const got = near(milo, [lessSugar, same]);
    expect(got.map((x) => x.product.id)).toEqual(["less"]);
    expect(got[0]!.reasons.join(" ")).toMatch(/less sugar/);
    expect(got[0]!.shortfall?.length).toBeGreaterThan(0);
  });
  it("not one that is about the same", () => {
    expect(near(milo, [same])).toEqual([]);
  });
  it("not one that pays for less sugar with more of something that matters as much", () => {
    expect(near(milo, [lessSugarMoreSalt]).map((x) => x.product.id)).not.toContain("salty");
  });
  it("never one with the person's allergen, or with values under review", () => {
    const peanut = { ...lessSugar, id: "pn", ingredients: ["Malt extract", "Peanuts", "Cocoa"] };
    expect(near(milo, [peanut], { ...BP, sensitivities: ["peanut"] })).toEqual([]);
    const odd = { ...lessSugar, id: "odd", carbs_g: 10 };
    expect(near(milo, [odd])).toEqual([]);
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
