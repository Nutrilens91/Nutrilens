import { describe, expect, it } from "vitest";
import {
  adviceFor,
  ADVICE,
  ALLERGENS,
  assess,
  CONDITIONS,
  DEFAULT_RULES,
  INTOLERANCES,
  lookFor,
  SENSITIVITIES,
  upgradeRulesConfig,
  validateRulesConfig,
  type HealthNeeds,
  type Product,
  type SensitivityId,
} from "../src";
import { DEMO_PRODUCTS } from "../src/fixtures";

/** Rules 2026.11.4: the expanded allergen / sensitivity / condition registry. */

const product = (ingredients: string[], over: Partial<Product> = {}): Product => ({ ...DEMO_PRODUCTS[0]!, ingredients, mayContain: "", ...over });
const only = (s: SensitivityId): HealthNeeds => ({ conditions: [], sensitivities: [s] });

describe("registry completeness", () => {
  it("every allergen, intolerance and condition has a lexicon or weights, a label and advice", () => {
    for (const id of SENSITIVITIES) {
      expect(DEFAULT_RULES.lexicons[id], id).toBeDefined();
      expect(DEFAULT_RULES.lexicons[id].terms.length, id).toBeGreaterThan(0);
      expect(ADVICE[id]?.tips.length, id).toBeGreaterThan(0);
    }
    for (const c of CONDITIONS) {
      expect(Object.keys(DEFAULT_RULES.conditionWeights[c]).length, c).toBeGreaterThan(0);
      expect(ADVICE[c]?.tips.length, c).toBeGreaterThan(0);
    }
    for (const a of ALLERGENS) expect(DEFAULT_RULES.lexicons[a].kind).toBe("allergy");
    for (const i of INTOLERANCES) expect(DEFAULT_RULES.lexicons[i].kind).toBe("intolerance");
  });

  it("the built-in rules pass their own validator", () => {
    expect(validateRulesConfig(DEFAULT_RULES, DEFAULT_RULES).ok).toBe(true);
  });
});

describe("new allergens", () => {
  const notSuitable: [SensitivityId, string][] = [
    ["mustard", "Mustard seed"],
    ["mustard", "Dijon"],
    ["celery", "Celeriac"],
    ["celery", "Celery salt"],
    ["lupin", "Lupin flour"],
    ["sulphites", "Preservative (E223)"],
    ["sulphites", "Sodium metabisulphite"],
    ["sulphites", "Sulphur dioxide"],
    ["maize", "Cornflour"],
    ["maize", "Maize starch"],
    ["maize", "Sweetcorn"],
    ["phenylalanine", "Sweeteners (aspartame, acesulfame K)"],
    ["phenylalanine", "E951"],
  ];
  it.each(notSuitable)("%s: %s is Not suitable", (id, ing) => {
    expect(assess(product([ing]), only(id)).status).toBe("not_suitable");
  });

  const caution: [SensitivityId, string][] = [
    ["celery", "Vegetable stock"],
    ["maize", "Glucose syrup"],
    ["maize", "Custard powder"],
    ["phenylalanine", "Sweetener"],
    ["fructose", "Honey"],
    ["fructose", "High fructose corn syrup"],
    ["msg", "Monosodium glutamate"],
    ["msg", "Flavour enhancer (E621)"],
    ["caffeine", "Guarana extract"],
    ["caffeine", "Coffee"],
  ];
  it.each(caution)("%s: %s is Caution", (id, ing) => {
    expect(assess(product([ing]), only(id)).status).toBe("caution");
  });

  const clear: [SensitivityId, string][] = [
    ["maize", "Black peppercorns"],
    ["maize", "Corned beef"],
    ["caffeine", "Decaffeinated coffee"],
    ["mustard", "Water"],
    ["sulphites", "Salted butter"],
  ];
  it.each(clear)("%s: %s does not match", (id, ing) => {
    expect(assess(product([ing], { nutr: DEMO_PRODUCTS[2]!.nutr }), only(id)).status).toBe("scored");
  });
});

describe("upgradeRulesConfig", () => {
  it("adds lexicons and weights a stored older version doesn't have, keeping its own edits", () => {
    const old = JSON.parse(JSON.stringify(DEFAULT_RULES)) as Record<string, Record<string, unknown>>;
    delete old.lexicons!.mustard;
    delete old.conditionWeights!.kidney;
    (old.lexicons!.fish as { terms: string[] }).terms = ["fish", "bonga", "extra-local-word"];
    expect(validateRulesConfig(old, DEFAULT_RULES).ok).toBe(false);
    const v = validateRulesConfig(upgradeRulesConfig(old), DEFAULT_RULES);
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.rules.lexicons.mustard.terms).toContain("mustard");
    expect(v.rules.conditionWeights.kidney).toEqual(DEFAULT_RULES.conditionWeights.kidney);
    expect(v.rules.lexicons.fish.terms).toContain("extra-local-word");
  });
});

describe("advice", () => {
  it("returns advice for each declared need, conditions first", () => {
    const a = adviceFor({ conditions: ["kidney"], sensitivities: ["maize"] });
    expect(a.map((x) => x.id)).toEqual(["kidney", "maize"]);
  });

  it("says what to look for on the nutrients that matter and aren't already low", () => {
    const noodles = DEMO_PRODUCTS[0]!; // salt 2.8, fat 18, saturates 8
    const tips = lookFor(noodles, { conditions: ["hypertension"], sensitivities: [] });
    // Salt first (weight 3); fat now counts too, as the general weights always apply (2026.11.6).
    expect(tips.map((t) => t.nutrient)).toEqual(["salt_g", "fat_g", "saturates_g"]);
    expect(tips[0]!.text).toBe("Salt: look for 0.3 g or less per 100 g (this one has 2.8 g).");
    const veg = DEMO_PRODUCTS[2]!; // salt and saturates low; fat 5 g is amber
    expect(lookFor(veg, { conditions: ["hypertension"], sensitivities: [] }).map((t) => t.nutrient)).toEqual(["fat_g"]);
    const allLow = { ...veg, nutr: { ...veg.nutr, fat_g: 2 } };
    expect(lookFor(allLow, { conditions: ["hypertension"], sensitivities: [] })).toEqual([]);
  });
});

describe("unverified options (second tier)", () => {
  it("offers only unverified products that pass the same bar; alternatives stay verified-only", async () => {
    const { alternatives, unverifiedOptions } = await import("../src");
    const malt = DEMO_PRODUCTS[3]!;
    const zero = { ...DEMO_PRODUCTS[5]!, nutr: { ...DEMO_PRODUCTS[5]!.nutr, salt_g: 0.02 } }; // unverified, now complete enough
    const pool = [...DEMO_PRODUCTS.slice(3, 5), zero];
    const general: HealthNeeds = { conditions: ["diabetes"], sensitivities: [] };
    // Rules 2026.11.25 (P0-02): with diabetes a drink option must itself be low in sugar, so
    // maltB (4.5 g per 100 ml) isn't offered; maltC (0.5 g) still is, in the unverified tier.
    expect(alternatives(malt, pool, general).map((a) => a.product.id)).toEqual([]);
    expect(unverifiedOptions(malt, pool, general).map((a) => a.product.id)).toEqual(["maltC"]);
    // PKU: "Sweetener" is a possible aspartame source → Caution → not offered.
    expect(unverifiedOptions(malt, pool, { conditions: [], sensitivities: ["phenylalanine"] })).toEqual([]);
  });
});

describe("unverified options must be genuinely good", () => {
  it("never offers an unverified Poor match, even if the scanned product is worse", async () => {
    const { unverifiedOptions, assess: run } = await import("../src");
    const noodles = DEMO_PRODUCTS[0]!;
    const lessBad = { ...noodles, id: "lessbad", verified: false, mayContain: "", ingredients: ["Wheat flour", "Salt"], nutr: { ...noodles.nutr, salt_g: 1.6, saturates_g: 5.5 } };
    const n: HealthNeeds = { conditions: ["hypertension"], sensitivities: [] };
    expect(run(lessBad, n).score!).toBeGreaterThan((run(noodles, n).score ?? 0) + 10);
    expect(run(lessBad, n).score!).toBeLessThan(50);
    expect(unverifiedOptions(noodles, [lessBad], n)).toEqual([]);
  });
});
