import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  alternatives,
  assess,
  completenessOf,
  DEFAULT_RULES,
  expandUpcE,
  findTerms,
  ingredientConflicts,
  matchText,
  normaliseLabel,
  parseBarcode,
  parseIngredients,
  type HealthNeeds,
  type Product,
} from "../src";
import { DEMO_PRODUCTS } from "../src/fixtures";

const needs = (sensitivities: HealthNeeds["sensitivities"], conditions: HealthNeeds["conditions"] = []): HealthNeeds => ({
  conditions,
  sensitivities,
});
const product = (over: Partial<Product>): Product => ({ ...DEMO_PRODUCTS[0]!, ...over });

describe("barcodes (W3)", () => {
  it("accepts valid EAN-13, EAN-8, UPC-A and GTIN-14 and canonicalises", () => {
    expect(parseBarcode("5 000159 484695")).toEqual({ ok: true, gtin: "5000159484695" });
    expect(parseBarcode("96385074")).toEqual({ ok: true, gtin: "96385074" });
    expect(parseBarcode("036000291452")).toEqual({ ok: true, gtin: "0036000291452" });
    expect(parseBarcode("05000159484695")).toEqual({ ok: true, gtin: "5000159484695" });
  });

  it("rejects a mistyped digit, wrong lengths and letters", () => {
    expect(parseBarcode("5000159484696")).toEqual({ ok: false, problem: "check_digit" });
    expect(parseBarcode("12345")).toEqual({ ok: false, problem: "length" });
    expect(parseBarcode("50001594846A5")).toEqual({ ok: false, problem: "not_digits" });
    expect(parseBarcode("  ")).toEqual({ ok: false, problem: "empty" });
  });

  it("catches every single-digit typo (property)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 12 }), fc.integer({ min: 1, max: 9 }), (pos, delta) => {
        const good = "5000159484695";
        const d = (Number(good[pos]) + delta) % 10;
        const bad = good.slice(0, pos) + d + good.slice(pos + 1);
        expect(parseBarcode(bad).ok).toBe(false);
      }),
    );
  });

  it("expands UPC-E", () => {
    expect(expandUpcE("01234565")).toBe("012345000065");
    expect(parseBarcode("01234565", "upce")).toEqual({ ok: true, gtin: "0012345000065" });
    expect(expandUpcE("01234566")).toBeNull();
  });
});

describe("ingredient parser (H4)", () => {
  it("splits only at top level and flattens nested lists", () => {
    const p = parseIngredients("Ingredients: Wheat flour (62%), Seasoning (salt, fish sauce (anchovy, salt)), sugar.");
    expect(p.items.map((i) => i.name)).toEqual(["Wheat flour", "Seasoning", "sugar"]);
    expect(p.items[1]!.text).toBe("Seasoning (salt, fish sauce (anchovy, salt))");
    expect(p.flat).toEqual(["Wheat flour", "Seasoning", "salt", "fish sauce", "anchovy", "salt", "sugar"]);
  });

  it("keeps allergy advice for matching, outside the list", () => {
    const p = parseIngredients("Maize, sugar, salt. Allergy advice: contains milk.");
    expect(p.flat).toEqual(["Maize", "sugar", "salt"]);
    expect(p.advice).toMatch(/contains milk/);
  });

  it("tolerates unbalanced brackets and square brackets", () => {
    expect(parseIngredients("Flavour [onion, garlic], salt (iodised").flat).toEqual(["Flavour", "onion", "garlic", "salt", "iodised"]);
  });

  it("finds an allergen hidden in a bracket, and highlights its parent", () => {
    const p = product({ ingredients: ["Maize", "Seasoning (salt, contains fish)"] });
    const a = assess(p, needs(["fish"]));
    expect(a.status).toBe("not_suitable");
    expect(ingredientConflicts("Seasoning (salt, contains fish)", needs(["fish"]))).toBe(true);
    expect(ingredientConflicts("Maize", needs(["fish"]))).toBe(false);
  });

  it("never splits a comma inside brackets into a false 'fish)' item", () => {
    expect(matchText(["Seasoning (salt, fish)"])).toContain("fish");
  });
});

describe("lexicon expansion (H2/H5)", () => {
  const hit = (id: keyof typeof DEFAULT_RULES.lexicons, text: string) =>
    findTerms(text, DEFAULT_RULES.lexicons[id].terms, DEFAULT_RULES.lexicons[id].exclusions);

  it("matches technical names and E-numbers in any spelling", () => {
    expect(hit("milk", "Sodium caseinate")).toEqual(["caseinate"]);
    expect(hit("milk", "Lactalbumin")).toEqual(["lactalbumin"]);
    expect(hit("egg", "Preservative (E 1105)")).toEqual(["e1105"]);
    expect(hit("egg", "Preservative E-1105")).toEqual(["e1105"]);
    expect(hit("soy", "Thickener (E426)")).toEqual(["e426"]);
  });

  it("treats 'sometimes made from' ingredients as Caution, not Not suitable", () => {
    const a = assess(product({ ingredients: ["Sugar", "Emulsifier (E322)"], mayContain: "" }), needs(["soy"]));
    expect(a.status).toBe("caution");
    expect(a.evidence.find((e) => e.code === "possible")?.text).toMatch(/sometimes made from soy/);
    expect(a.score).not.toBeNull();
  });

  it("does not flag sunflower lecithin as soy", () => {
    const a = assess(product({ ingredients: ["Sugar", "Emulsifier (sunflower lecithin)"], mayContain: "" }), needs(["soy"]));
    expect(a.status).toBe("scored");
  });

  it("custard powder is only a possible milk source; dairy-free is not milk", () => {
    expect(assess(product({ ingredients: ["Custard powder"], mayContain: "" }), needs(["milk"])).status).toBe("caution");
    expect(assess(product({ ingredients: ["Dairy-free creamer base"], mayContain: "" }), needs(["milk"])).status).toBe("caution");
    expect(hit("milk", "Dairy-free spread")).toEqual([]);
  });

  it("nut look-alikes are not tree nuts", () => {
    expect(assess(product({ ingredients: ["Tiger nut", "Nutmeg", "Kola nut"], mayContain: "" }), needs(["tree_nuts"])).status).toBe("scored");
  });

  it("Nigerian names (to be confirmed by native speakers)", () => {
    expect(hit("fish", "Dried eja")).toEqual(["eja"]);
    expect(hit("peanut", "Gyada")).toEqual(["gyada"]);
    expect(hit("milk", "Fried wara")).toEqual(["wara"]);
    expect(hit("soy", "Awara")).toEqual(["awara"]);
  });

  it("every lexicon has a noun and a possible list", () => {
    for (const lex of Object.values(DEFAULT_RULES.lexicons)) {
      expect(lex.noun.length).toBeGreaterThan(1);
      expect(Array.isArray(lex.possible)).toBe(true);
    }
  });
});

describe("label normalisation (H13/H14)", () => {
  it("converts kJ to kcal and sodium to salt", () => {
    const n = normaliseLabel({ kind: "food", basis: "100g", energyKj: 1674, sodium: 0.4, fat: 10, saturates: 2, sugars: 3 });
    expect(n.nutr.energy_kcal).toBe(400);
    expect(n.nutr.salt_g).toBe(1);
    expect(n.notes.join(" ")).toMatch(/kJ/);
    expect(n.notes.join(" ")).toMatch(/sodium/);
  });

  it("prefers the label's own kcal and salt when given", () => {
    const n = normaliseLabel({ kind: "food", basis: "100g", energyKcal: 100, energyKj: 9999, salt: 0.5, sodium: 9 });
    expect(n.nutr.energy_kcal).toBe(100);
    expect(n.nutr.salt_g).toBe(0.5);
    expect(n.notes).toEqual([]);
  });

  it("converts per serving to per 100 using the serving size", () => {
    const n = normaliseLabel({ kind: "food", basis: "serving", servingSize: 30, sugars: 6, salt: 0.15, energyKcal: 120, fat: 3, saturates: 1 });
    expect(n.nutr.sugars_g).toBe(20);
    expect(n.nutr.salt_g).toBe(0.5);
    expect(n.nutr.energy_kcal).toBe(400);
  });

  it("refuses to score per-serving values with no serving size", () => {
    const n = normaliseLabel({ kind: "food", basis: "serving", sugars: 6, salt: 0.15 });
    expect(Object.values(n.nutr).every((v) => v === null)).toBe(true);
    const p = product({ nutr: n.nutr });
    expect(assess(p, needs([], ["diabetes"])).status).toBe("insufficient");
  });

  it("notes a drink labelled per 100 g", () => {
    expect(normaliseLabel({ kind: "drink", basis: "100g", sugars: 10 }).notes.join(" ")).toMatch(/per 100 ml/);
  });

  it("flags implausible panels for a reviewer (D2)", () => {
    expect(normaliseLabel({ kind: "food", basis: "100g", fat: 2, saturates: 5 }).problems.length).toBe(1);
    expect(normaliseLabel({ kind: "food", basis: "100g", fat: 60, carbs: 60, protein: 10 }).problems.join(" ")).toMatch(/add up/);
    expect(normaliseLabel({ kind: "food", basis: "100g", energyKcal: 50, fat: 20, carbs: 50, protein: 10 }).problems.join(" ")).toMatch(/Calories/);
    expect(normaliseLabel({ kind: "food", basis: "100g", sugars: -1 }).problems.length).toBe(1);
    expect(normaliseLabel({ kind: "food", basis: "100g", energyKcal: 460, fat: 18, saturates: 8, carbs: 65, protein: 9 }).problems).toEqual([]);
  });

  it("completeness counts the 6 fields", () => {
    const full = { energy_kcal: 1, fat_g: 1, saturates_g: 1, sugars_g: 1, salt_g: 1 };
    expect(completenessOf({ name: "A", brand: "B", packSize: 70, ingredients: ["x"], nutr: full, categoryId: "c" })).toBe(6);
    expect(completenessOf({ name: "A", brand: "", packSize: null, ingredients: [], nutr: { ...full, salt_g: null }, categoryId: "uncategorised" })).toBe(1);
  });
});

describe("commission cannot change ranking (C1)", () => {
  const candidates = DEMO_PRODUCTS;
  const commercial = fc.record({
    commission: fc.double({ min: 0, max: 1, noNaN: true }),
    priceNgn: fc.integer({ min: 0, max: 100_000 }),
    sponsored: fc.boolean(),
    offerRank: fc.integer(),
  });

  it("output is identical whatever commercial fields are attached (property)", () => {
    const base = DEMO_PRODUCTS.find((p) => p.id === "noodles")!;
    const n = needs([], ["hypertension"]);
    const expected = alternatives(base, candidates, n).map((a) => a.product.id);
    fc.assert(
      fc.property(fc.array(commercial, { minLength: candidates.length, maxLength: candidates.length }), (extras) => {
        const tagged = candidates.map((p, i) => ({ ...p, ...extras[i] }) as Product);
        expect(alternatives(base, tagged, n).map((a) => a.product.id)).toEqual(expected);
      }),
    );
  });

  it("the ranking function's signature has no slot for offers", () => {
    // Type-level guard: a sixth argument does not exist.
    // @ts-expect-error alternatives() takes no offers/commission parameter
    alternatives(DEMO_PRODUCTS[0]!, DEMO_PRODUCTS, needs([]), DEFAULT_RULES, 3, { commission: 1 });
    expect(alternatives.length).toBeLessThanOrEqual(5);
  });

  it("is ordered by score only, and candidate order never matters (property)", () => {
    const base = DEMO_PRODUCTS.find((p) => p.id === "malt")!;
    const n = needs([], ["diabetes"]);
    const expected = alternatives(base, candidates, n).map((a) => a.product.id);
    fc.assert(
      fc.property(fc.shuffledSubarray([...candidates], { minLength: candidates.length }), (shuffled) => {
        expect(alternatives(base, shuffled, n).map((a) => a.product.id)).toEqual(expected);
      }),
    );
  });
});
