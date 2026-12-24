import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ALLERGENS,
  alternatives,
  assess,
  band,
  compareNutrients,
  DEFAULT_RULES,
  estimateIntake,
  findTerms,
  ingredientConflicts,
  NUTRIENTS,
  points,
  scoreWith,
  weightsFor,
  type HealthNeeds,
  type NutrientKey,
  type Product,
} from "../src";
import { DEMO_PRODUCTS } from "../src/fixtures";

const base: Product = {
  id: "x", name: "X", brand: "B", categoryId: "c", categoryName: "C", kind: "food", packSize: 100,
  verified: true, completeness: 6, mayContain: "", ingredients: ["Water"],
  nutr: { sugars_g: 1, fat_g: 1, saturates_g: 1, salt_g: 0.1, energy_kcal: 100 },
};
const NO: HealthNeeds = { conditions: [], sensitivities: [] };

describe("bands — FSA boundaries", () => {
  it.each([
    ["food", "sugars_g", 5, "green"], ["food", "sugars_g", 5.01, "amber"], ["food", "sugars_g", 22.5, "amber"], ["food", "sugars_g", 22.51, "red"],
    ["food", "salt_g", 0.3, "green"], ["food", "salt_g", 1.5, "amber"], ["food", "salt_g", 1.51, "red"],
    ["drink", "sugars_g", 2.5, "green"], ["drink", "sugars_g", 11.25, "amber"], ["drink", "sugars_g", 11.26, "red"],
    ["drink", "saturates_g", 0.75, "green"], ["drink", "saturates_g", 2.51, "red"],
  ] as const)("%s %s %d → %s", (kind, n, v, expected) => {
    expect(band(v, kind, n)).toBe(expected);
  });
  it("missing value has its own band", () => expect(band(null, "food", "salt_g")).toBe("none"));
});

describe("points curve", () => {
  it("is continuous at the thresholds", () => {
    for (const kind of ["food", "drink"] as const) {
      for (const n of NUTRIENTS) {
        const [lo, hi] = DEFAULT_RULES.thresholds[kind][n];
        expect(points(lo, kind, n)).toBeCloseTo(80);
        expect(points(hi, kind, n)).toBeCloseTo(40);
        expect(points(0, kind, n)).toBe(100);
        expect(points(hi * 2, kind, n)).toBe(0);
        expect(points(hi * 10, kind, n)).toBe(0);
      }
    }
  });

  it("never increases as a nutrient rises (property)", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("food" as const, "drink" as const),
        fc.constantFrom(...NUTRIENTS),
        fc.double({ min: 0, max: 1000, noNaN: true }),
        fc.double({ min: 0, max: 1000, noNaN: true }),
        (kind, n, a, b) => {
          const [lo, hi] = [Math.min(a, b), Math.max(a, b)];
          expect(points(lo, kind, n)).toBeGreaterThanOrEqual(points(hi, kind, n));
        },
      ),
    );
  });
});

describe("scores", () => {
  const nutrArb = fc.record({
    sugars_g: fc.double({ min: 0, max: 80, noNaN: true }),
    fat_g: fc.double({ min: 0, max: 80, noNaN: true }),
    saturates_g: fc.double({ min: 0, max: 40, noNaN: true }),
    salt_g: fc.double({ min: 0, max: 10, noNaN: true }),
    energy_kcal: fc.double({ min: 0, max: 900, noNaN: true }),
  });
  const needsArb = fc.record({
    conditions: fc.subarray(["hypertension", "diabetes", "weight"] as const),
    sensitivities: fc.constant([] as const),
  });

  it("lowering any nutrient never lowers the score (property)", () => {
    fc.assert(
      fc.property(nutrArb, needsArb, fc.constantFrom(...NUTRIENTS), fc.double({ min: 0, max: 1, noNaN: true }), (nutr, needs, n, f) => {
        const p: Product = { ...base, nutr };
        const lower: Product = { ...base, nutr: { ...nutr, [n]: nutr[n] * f } };
        const w = weightsFor(needs);
        expect(scoreWith(lower, w).score!).toBeGreaterThanOrEqual(scoreWith(p, w).score!);
      }),
    );
  });

  it("stays within 0–100 (property)", () => {
    fc.assert(
      fc.property(nutrArb, needsArb, (nutr, needs) => {
        const s = scoreWith({ ...base, nutr }, weightsFor(needs)).score!;
        expect(s).toBeGreaterThanOrEqual(0);
        expect(s).toBeLessThanOrEqual(100);
      }),
    );
  });

  it("a small reformulation inside one band moves the score (loophole H7)", () => {
    const hyp: HealthNeeds = { conditions: ["hypertension"], sensitivities: [] };
    const a = assess({ ...base, nutr: { ...base.nutr, salt_g: 1.4 } }, hyp).score!;
    const b = assess({ ...base, nutr: { ...base.nutr, salt_g: 1.0 } }, hyp).score!;
    expect(b).toBeGreaterThan(a);
  });

  it("merges condition weights by maximum", () => {
    // Conditions raise the general weights; they never drop a nutrient (2026.11.6, audit H1).
    expect(weightsFor({ conditions: ["hypertension", "diabetes"], sensitivities: [] })).toEqual({
      salt_g: 3, saturates_g: 1, sugars_g: 3, fat_g: 1,
    });
    expect(weightsFor(NO)).toEqual(DEFAULT_RULES.generalWeights);
  });

  it("drops a missing low-weight nutrient but blocks on a missing key one", () => {
    const missingSat: Product = { ...base, nutr: { ...base.nutr, saturates_g: null } };
    const hyp: HealthNeeds = { conditions: ["hypertension"], sensitivities: [] };
    expect(assess(missingSat, hyp).status).toBe("scored");
    const missingSalt: Product = { ...base, nutr: { ...base.nutr, salt_g: null } };
    expect(assess(missingSalt, hyp).status).toBe("insufficient");
    const allMissing: Product = { ...base, nutr: { sugars_g: null, fat_g: null, saturates_g: null, salt_g: null, energy_kcal: null } };
    expect(assess(allMissing, NO).score).toBeNull();
  });
});

describe("lexicon matching (loophole H2)", () => {
  const sea = { terms: [...DEFAULT_RULES.lexicons.fish.terms, ...DEFAULT_RULES.lexicons.crustaceans.terms] };
  const lac = DEFAULT_RULES.lexicons.lactose;

  it("matches plurals and local names", () => {
    expect(findTerms("Dried shrimps, salt", sea.terms)).toEqual(["shrimp"]);
    expect(findTerms("Seasoning (contains ede)", sea.terms)).toEqual(["ede"]);
    expect(findTerms("Crustaceans", sea.terms)).toEqual(["crustacean"]);
  });

  it("ignores accents and case", () => {
    expect(findTerms("ẸDẸ powder", sea.terms)).toEqual(["ede"]);
  });

  it("matches whole words only", () => {
    expect(findTerms("Crayfish powder", ["fish"])).toEqual([]);
    expect(findTerms("Shellfish extract", ["fish"])).toEqual([]);
    expect(findTerms("Fish sauce", ["fish"])).toEqual(["fish"]);
    expect(findTerms("Swedish crackers", ["ede"])).toEqual([]);
  });

  it("applies exclusions", () => {
    expect(findTerms("Coconut milk, cocoa butter, lactose-free milk", lac.terms, lac.exclusions)).toEqual([]);
    expect(findTerms("Coconut milk, whey", lac.terms, lac.exclusions)).toEqual(["whey"]);
  });

  it("treats user words literally (no regex injection)", () => {
    expect(findTerms("a+b mix", ["a+b"])).toEqual(["a+b"]);
    expect(findTerms("aaaa", ["(a+)+$"])).toEqual([]);
    expect(() => findTerms("x", ["[", "\\", "(?<"])).not.toThrow();
  });

  it("highlights only the conflicting ingredient (loophole H12)", () => {
    const n: HealthNeeds = { conditions: [], sensitivities: ["lactose"] };
    expect(ingredientConflicts("Coconut milk", n)).toBe(false);
    expect(ingredientConflicts("Milk solids", n)).toBe(true);
  });
});

describe("full allergen list (Phase 2)", () => {
  const L = DEFAULT_RULES.lexicons;
  const hit = (id: keyof typeof L, text: string) => findTerms(text, L[id].terms, L[id].exclusions);

  it("flags gluten in malt drinks and wheat products, not in gluten-free claims", () => {
    expect(hit("gluten", "Water, malted barley, sugar")).toContain("malted barley");
    expect(hit("gluten", "Wheat flour")).toEqual(["wheat"]);
    expect(hit("gluten", "Gluten-free oats, buckwheat")).toEqual([]);
  });

  it("treats lactose-free milk as milk for a milk ALLERGY but not for lactose intolerance", () => {
    expect(hit("milk", "Lactose-free milk")).toContain("milk");
    expect(hit("lactose", "Lactose-free milk")).toEqual([]);
    expect(hit("milk", "Coconut milk, cocoa butter")).toEqual([]);
  });

  it("covers Nigerian names and common forms", () => {
    expect(hit("peanut", "Groundnut oil")).toEqual(["groundnut"]);
    expect(hit("peanut", "Kuli-kuli pieces")).toEqual(["kuli-kuli"]);
    expect(hit("sesame", "Toasted beniseed")).toEqual(["beniseed"]);
    expect(hit("molluscs", "Snails (igbin)")).toEqual(["snail", "igbin"]);
    expect(hit("fish", "Anchovies")).toEqual(["anchovy", "anchovies"]);
  });

  it("avoids look-alikes", () => {
    expect(hit("egg", "Egg plant, nutmeg")).toEqual([]);
    expect(hit("tree_nuts", "Coconut, nutmeg, butternut")).toEqual([]);
    expect(hit("soy", "Soy lecithin")).toEqual(["soy"]);
  });

  it("every allergen has a lexicon and allergies block the score", () => {
    for (const id of ALLERGENS) {
      expect(L[id].kind).toBe("allergy");
      expect(L[id].terms.length).toBeGreaterThan(0);
    }
    const n: HealthNeeds = { conditions: [], sensitivities: ["gluten"] };
    expect(assess(DEMO_PRODUCTS[3]!, n).status).toBe("not_suitable");
  });
});

describe("custom avoid words (loophole H6)", () => {
  it("treats a custom word like an allergy, and its trace like a caution", () => {
    const n: HealthNeeds = { conditions: [], sensitivities: [], customAvoid: ["sesame"] };
    expect(assess({ ...base, ingredients: ["Sesame seeds"] }, n).status).toBe("not_suitable");
    expect(assess({ ...base, mayContain: "May contain sesame" }, n).status).toBe("caution");
  });
});

describe("ranking integrity (loophole C1)", () => {
  it("is unaffected by any extra commercial fields on products", () => {
    const n: HealthNeeds = { conditions: ["hypertension"], sensitivities: [] };
    const target = DEMO_PRODUCTS[0]!;
    const plain = alternatives(target, DEMO_PRODUCTS, n).map((a) => a.product.id);
    fc.assert(
      fc.property(fc.array(fc.double({ min: 0, max: 1_000_000, noNaN: true }), { minLength: DEMO_PRODUCTS.length, maxLength: DEMO_PRODUCTS.length }), (commissions) => {
        const withMoney = DEMO_PRODUCTS.map((p, i) => ({ ...p, commission: commissions[i], price: commissions[i] }));
        expect(alternatives(target, withMoney, n).map((a) => a.product.id)).toEqual(plain);
      }),
    );
  });
});

describe("intake and compare", () => {
  const noodles = DEMO_PRODUCTS[0]!;
  const maltC = DEMO_PRODUCTS[5]!;

  it("uses the real pack size and per-100 values", () => {
    const e = estimateIntake(noodles, 70);
    expect(e).toMatchObject({ quantity: 70, sugars_g: 2.1, salt_g: 1.96, energy_kcal: 322, carbs_g: null, hasGaps: false });
    // Fat and saturated fat for food tracking (2026-12-05): per-100 values × 0.7.
    expect(e.fat_g).toBe(Math.round((noodles.nutr.fat_g as number) * 0.7 * 10) / 10);
    expect(e.saturates_g).toBe(Math.round((noodles.nutr.saturates_g as number) * 0.7 * 10) / 10);
  });

  it("keeps two decimals of salt, so a logged pack adds up with the day card (walk-through 2026-12-24)", () => {
    // 3.54 g per 100 g × 70 g = 2.478 g. Logged as 2.5 g, the day card said 2.5 + 2.48 = 4.98 g.
    const e = estimateIntake({ ...noodles, nutr: { ...noodles.nutr, salt_g: 3.54 } }, 70);
    expect(e.salt_g).toBe(2.48);
  });

  it("keeps gaps as null and flags them (loophole H11)", () => {
    const e = estimateIntake(maltC, 330);
    expect(e.salt_g).toBeNull();
    expect(e.hasGaps).toBe(true);
  });

  it("rejects nonsense quantities and clamps to 3 packs", () => {
    expect(() => estimateIntake(noodles, 0)).toThrow(RangeError);
    expect(() => estimateIntake(noodles, Number.NaN)).toThrow(RangeError);
    expect(estimateIntake(noodles, 10_000).quantity).toBe(210);
  });

  it("marks the lower value and never a winner when data is missing", () => {
    const rows = compareNutrients(DEMO_PRODUCTS[3]!, maltC);
    const salt = rows.find((r) => r.nutrient === ("salt_g" as NutrientKey))!;
    expect(salt.lower).toBeNull();
    const sugar = rows.find((r) => r.nutrient === "sugars_g")!;
    expect(sugar.lower).toBe("b");
  });
});
