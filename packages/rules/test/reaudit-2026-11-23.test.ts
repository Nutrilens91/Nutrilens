import { describe, expect, it } from "vitest";
import {
  alternatives,
  assess,
  classifyWater,
  DEFAULT_RULES,
  findTerms,
  foreignIngredientLanguage,
  matchLabel,
  parseIngredients,
  UNRECOGNISED_LANGUAGE,
  type HealthNeeds,
  type Product,
} from "../src";
import { DEMO_PRODUCTS } from "../src/fixtures";

/**
 * Regression tests for the re-audit of 2026-11-23 (rules 2026.11.8). Each case is the input that
 * showed the problem; the comment gives the result before the fix.
 */

const product = (o: Partial<Product>): Product => ({
  id: "p",
  name: "Test product",
  brand: "Test",
  categoryId: "test",
  categoryName: "Test",
  kind: "food",
  packSize: 100,
  verified: true,
  completeness: 6,
  ingredients: ["Rice"],
  mayContain: "",
  nutr: { energy_kcal: 100, fat_g: 1, saturates_g: 0.5, sugars_g: 1, salt_g: 0.1 },
  ...o,
});
const needs = (conditions: string[] = [], sensitivities: string[] = [], customAvoid: string[] = []): HealthNeeds =>
  ({ conditions, sensitivities, customAvoid }) as unknown as HealthNeeds;
const NONE = needs();
const NO_PANEL = { energy_kcal: null, fat_g: null, saturates_g: null, sugars_g: null, salt_g: null };

describe("R1: more ingredient lists we can't read are unchecked, not clear", () => {
  it.each([
    ["Arabic", ["دقيق القمح", "سكر", "حليب"]],
    ["Chinese", ["小麦粉", "白砂糖", "牛奶"]],
    ["Dutch", ["Volle melk", "suiker", "tarwebloem", "eieren"]],
    ["Dutch", ["TARWEBLOEM", "WATER"]],
    ["Turkish", ["Buğday unu", "şeker", "süt tozu", "yumurta"]],
    ["Indonesian", ["Tepung terigu", "minyak sawit", "garam", "gula", "susu bubuk"]],
    ["German", ["Vollmilch", "Zucker"]],
    ["French", ["Lait"]],
    ["French", ["Arachides"]],
    ["French", ["Noix de cajou", "sel"]],
    ["Spanish", ["Cacahuetes", "sal"]],
  ])("%s %j: Not enough data for a milk, peanut, nut or gluten allergy (was Good match 94, 'No conflicts found')", (lang, ingredients) => {
    expect(foreignIngredientLanguage(ingredients)).toBe(lang);
    const a = assess(product({ ingredients }), needs([], ["milk", "peanut", "tree_nuts", "gluten"]));
    expect(a.status).toBe("insufficient");
    expect(a.unchecked).toBe(true);
    expect(a.evidence.map((e) => e.code)).not.toContain("clear");
  });

  it("flags a long list in a language we have no words for (Czech)", () => {
    const czech = ["BIO mléko", "BIO mléčná bílkovina", "jogurtová kultura", "kultura Bifidobacterium a Lactobacillus acidophilus"];
    expect(foreignIngredientLanguage(czech)).toBe(UNRECOGNISED_LANGUAGE);
    expect(assess(product({ ingredients: czech }), needs([], ["milk"])).status).toBe("insufficient");
  });

  it("still reads English, bilingual and local-name lists", () => {
    for (const p of DEMO_PRODUCTS) expect(foreignIngredientLanguage(p.ingredients)).toBeNull();
    for (const list of [
      ["Sugar", "cocoa butter", "cocoa mass", "vanilla"],
      ["Glucose", "Lactose", "Maltodextrin", "Aroma"],
      ["Zobo leaves", "ginger", "cloves", "pineapple"],
      ["Ugwu", "uziza", "ogiri", "iru", "egusi"],
      ["Garri"],
      ["Peanuts (cacahuetes)"],
      ["Non-alcoholic malt beer"],
      ["Dried fruits", "au jus"],
      ["Wheat flour سكر", "sugar", "milk powder حليب"],
      // A trilingual label that carries a full English list.
      ["peanuts (53%)", "wheat flour", "sugar", "coconut cream (3%)", "salt", "cacahuetes", "harina de trigo", "azúcar", "sal", "arachides", "farine de blé", "sucre", "sel"],
    ])
      expect(foreignIngredientLanguage(list), list.join(", ")).toBeNull();
  });
});

describe("R2: 'X free' isn't a negation before 'range', 'from' or 'flowing'", () => {
  it("'Pasteurised egg free range' is egg (was Good match 94 for an egg allergy)", () => {
    expect(assess(product({ ingredients: ["Pasteurised egg free range", "Sugar"] }), needs([], ["egg"])).status).toBe("not_suitable");
  });
  it("'milk free from hormones' is milk", () => {
    expect(assess(product({ ingredients: ["Wheat flour", "milk free from hormones"] }), needs([], ["milk"])).status).toBe("not_suitable");
  });
  it("real negations still work", () => {
    expect(findTerms("peanut-free, egg free, free from milk, contains no soy", ["peanut", "egg", "milk", "soy"])).toEqual([]);
  });
});

describe("R3: a need this version doesn't know is reported, not a crash", () => {
  it("says it couldn't be checked (was a TypeError)", () => {
    const a = assess(product({}), needs([], ["banana"]));
    expect(a.status).toBe("insufficient");
    expect(a.unchecked).toBe(true);
    expect(a.score).toBeNull();
  });
  it("known needs beside it are still checked", () => {
    expect(assess(product({ ingredients: ["Milk"] }), needs([], ["banana", "milk"])).status).toBe("not_suitable");
  });
});

describe("R5: a negative value is missing data", () => {
  it("doesn't score 100 (was Good match 100)", () => {
    const a = assess(product({ nutr: { energy_kcal: -5, fat_g: -1, saturates_g: -1, sugars_g: -1, salt_g: -1 } }), NONE);
    expect(a.status).toBe("insufficient");
    expect(a.score).toBeNull();
  });
});

describe("R6, R7: 'may contain' left in stored text is a trace", () => {
  it("in an ingredient string (was Not suitable)", () => {
    const a = assess(product({ ingredients: ["Wheat flour (may contain soy)", "salt"] }), needs([], ["soy"]));
    expect(a.status).toBe("caution");
    expect(a.evidence[0]?.code).toBe("trace");
  });
  it("in the allergy statement (was Not suitable for milk)", () => {
    const p = product({ allergyAdvice: "Contains wheat. May contain milk" });
    expect(assess(p, needs([], ["milk"])).status).toBe("caution");
    expect(assess(p, needs([], ["gluten"])).status).toBe("not_suitable");
  });
  it("'Contains traces of milk' leaves no 'Contains' ingredient behind", () => {
    const p = parseIngredients("Sugar, cocoa. Contains traces of milk and nuts.");
    expect(p.items.map((i) => i.name)).toEqual(["Sugar", "cocoa"]);
    expect(p.mayContain).toBe("Contains traces of milk and nuts");
  });
});

describe("R8: a declared zero isn't trans fat", () => {
  it.each(["Trans fat 0", "Trans fat: nil", "Trans fat 0%", "Trans-fat: zero", "Trans fats none"])("%j takes nothing off for heart disease (was −20)", (t) => {
    expect(assess(product({ ingredients: ["Vegetable oil", t] }), needs(["heart"])).penalty).toBe(0);
  });
  it.each(["Trans fat 0.5g", "Trans fat 2", "Partially hydrogenated oil"])("%j still counts", (t) => {
    expect(assess(product({ ingredients: ["Vegetable oil", t] }), needs(["heart"])).penalty).toBe(20);
  });
});

describe("R9: soft drinks called beer aren't alcohol", () => {
  it.each(["Ginger beer", "Root beer extract", "Non-alcoholic malt beer", "Alcohol-free beer"])("%j gives no fatty liver Caution", (t) => {
    expect(assess(product({ ingredients: ["Water", "Sugar", t] }), needs(["fatty_liver"])).status).toBe("scored");
  });
  it("beer still does", () => {
    expect(assess(product({ ingredients: ["Water", "Beer"] }), needs(["fatty_liver"])).status).toBe("caution");
  });
});

describe("R10: a drink with 'water' in its name isn't always water", () => {
  const drink = (name: string) => product({ name, kind: "drink", categoryId: "drinks", ingredients: [], nutr: NO_PANEL });
  it.each(["Robinsons Barley Water", "Sweet Water Drink", "Holy Water Malt", "Gripe Water", "Honey Water", "Rice Water"])(
    "%j with no panel is Not enough data, not 'Recommended' (was Good match 100)",
    (name) => {
      expect(classifyWater(drink(name))?.type).toBe("flavoured");
      const a = assess(drink(name), needs(["diabetes"]));
      expect(a.status).toBe("insufficient");
      expect(a.evidence.some((e) => e.text.startsWith("Recommended"))).toBe(false);
    },
  );
  it.each(["Eva Table Water 75cl", "Nestle Pure Life Drinking Water", "Aquafina", "Sparkling Mineral Water"])("%j is still plain water", (name) => {
    const p = product({ name, kind: "drink", categoryId: "water", ingredients: [], nutr: NO_PANEL });
    expect(assess(p, NONE).score).toBe(100);
  });
});

describe("R11: a Caution product gets options that pass the person's checks", () => {
  const scanned = product({ id: "s", mayContain: "May contain peanuts" });
  const clean = product({ id: "c" });
  const worse = product({ id: "w", nutr: { energy_kcal: 300, fat_g: 10, saturates_g: 4, sugars_g: 15, salt_g: 1 } });
  const peanut = needs([], ["peanut"]);

  it("offers an equally good product without the trace warning (was no options)", () => {
    expect(matchLabel(assess(scanned, peanut))).toBe("Caution");
    const alts = alternatives(scanned, [clean, worse], peanut);
    expect(alts.map((a) => a.product.id)).toEqual(["c"]);
    expect(alts[0]?.reasons[0]).toBe("Passes your allergy and intolerance checks");
  });
  it("never one that is also Caution, or worse for everyone", () => {
    expect(alternatives(scanned, [{ ...clean, id: "t", mayContain: "May contain nuts" }, worse], peanut)).toEqual([]);
  });
  it("a scored product still needs the margin", () => {
    expect(alternatives(clean, [{ ...clean, id: "same" }], peanut)).toEqual([]);
  });
});

describe("R12: avoid words match '-ies' plurals", () => {
  it("'strawberry' matches 'Strawberries' (was no match: Good match)", () => {
    expect(assess(product({ ingredients: ["Sugar", "Strawberries (10%)"] }), needs([], [], ["strawberry"])).status).toBe("not_suitable");
  });
  it("doesn't over-match", () => {
    expect(findTerms("rye flour, soy, barley", ["ry", "so", "barle"])).toEqual([]);
    expect(findTerms("soys, keys", ["soy", "key"])).toEqual(["soy", "key"]);
  });
});

it("is rules version 2026.11.8 or later", () => {
  const [y, m, n] = DEFAULT_RULES.version.split(".").map(Number) as [number, number, number];
  expect(y * 10000 + m * 100 + n).toBeGreaterThanOrEqual(20261100 + 8);
});
