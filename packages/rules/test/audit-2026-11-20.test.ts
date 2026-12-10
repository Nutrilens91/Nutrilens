import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  alternatives,
  assess,
  DEFAULT_RULES,
  foreignIngredientLanguage,
  generalScore,
  matchLabel,
  MIN_ALTERNATIVE_SCORE,
  unverifiedOptions,
  upgradeRulesConfig,
  validateRulesConfig,
  type HealthNeeds,
  type Product,
  type RulesConfig,
} from "../src";
import { DEMO_PRODUCTS } from "../src/fixtures";

/**
 * Regression tests for the recommendation audit of 2026-11-20 (rules 2026.11.6). Each case is
 * the input that showed the problem; the comment gives the result before the fix.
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

describe("C1: ingredient lists in other languages are unchecked, not clear", () => {
  const french = product({ ingredients: ["Farine de blé", "sucre", "lait écrémé en poudre", "beurre", "oeufs"] });

  it("doesn't tell someone with an allergy there are no conflicts (was Good match 94)", () => {
    const a = assess(french, needs([], ["milk", "egg", "gluten"]));
    expect(a.status).toBe("insufficient");
    expect(a.score).toBeNull();
    expect(a.evidence.map((e) => e.code)).not.toContain("clear");
    expect(a.evidence.find((e) => e.code === "missing_blocking")?.text).toMatch(/in French/);
  });

  it("applies to avoid words too", () => {
    expect(assess(french, needs([], [], ["palm oil"])).status).toBe("insufficient");
  });

  it("still reports what it could match: an English allergy statement keeps Not suitable", () => {
    const a = assess({ ...french, allergyAdvice: "Allergy advice: milk" }, needs([], ["milk"]));
    expect(a.status).toBe("not_suitable");
  });

  it("keeps the score for people with no allergies, with a note that ingredients weren't checked", () => {
    const a = assess(french, NONE);
    expect(a.status).toBe("scored");
    expect(a.evidence.some((e) => e.code === "note" && /in French/.test(e.text))).toBe(true);
  });

  it("recognises Spanish, Portuguese, Italian and German lists", () => {
    expect(foreignIngredientLanguage(["Agua carbonatada", "azúcar", "colorante: E-150d"])).toBe("Spanish");
    expect(foreignIngredientLanguage(["Óleo vegetal", "Água", "Sal", "Emulsificante vegetal"])).toBe("Portuguese");
    expect(foreignIngredientLanguage(["Acqua", "zucchero", "succo di limone"])).toBe("Italian");
    expect(foreignIngredientLanguage(["Wasser", "Zucker", "Zitronensäure"])).toBe("German");
  });

  it("never flags English lists, including every demo product and bilingual labels", () => {
    for (const p of DEMO_PRODUCTS) expect(foreignIngredientLanguage(p.ingredients)).toBeNull();
    expect(foreignIngredientLanguage(["Wheat flour (farine de blé)", "sugar (sucre)", "palm oil", "salt", "milk powder"])).toBeNull();
    expect(foreignIngredientLanguage(["Carbonated water", "Sugar", "Phosphoric acid", "Caffeine", "Natural flavourings"])).toBeNull();
    expect(foreignIngredientLanguage([])).toBeNull();
  });

  it("never recommends a product whose list we can't read", () => {
    const scanned = product({ id: "s", nutr: { energy_kcal: 400, fat_g: 20, saturates_g: 9, sugars_g: 30, salt_g: 2 } });
    const unreadable = { ...french, id: "fr", nutr: { energy_kcal: 100, fat_g: 1, saturates_g: 0.5, sugars_g: 1, salt_g: 0.1 } };
    expect(alternatives(scanned, [unreadable], NONE)).toEqual([]);
    expect(unverifiedOptions(scanned, [{ ...unreadable, verified: false }], NONE)).toEqual([]);
  });
});

describe("C2: an allergy statement's bare 'nuts' means tree nuts", () => {
  it("makes Open Food Facts' en:nuts Not suitable for a tree nut allergy (was Caution)", () => {
    const a = assess(product({ ingredients: ["Sugar", "Cocoa butter"], allergyAdvice: "Allergy advice: nuts" }), needs([], ["tree_nuts"]));
    expect(a.status).toBe("not_suitable");
  });

  it("matches 'Contains: tree nuts' and 'tree nut' as definite", () => {
    for (const t of ["Contains: tree nuts", "Allergy advice: contains tree nut"])
      expect(assess(product({ allergyAdvice: t }), needs([], ["tree_nuts"])).status).toBe("not_suitable");
  });

  it("leaves named nuts alone: peanuts stay peanut, tiger nuts aren't tree nuts", () => {
    expect(assess(product({ allergyAdvice: "Allergy advice: peanuts" }), needs([], ["tree_nuts"])).status).not.toBe("not_suitable");
    expect(assess(product({ allergyAdvice: "Allergy advice: peanuts" }), needs([], ["peanut"])).status).toBe("not_suitable");
    expect(assess(product({ allergyAdvice: "Allergy advice: tiger nuts" }), needs([], ["tree_nuts"])).status).toBe("scored");
  });
});

describe("C3: plain flour, noodles, pasta and bread are a possible gluten source", () => {
  const gluten = needs([], ["gluten"]);

  it.each([
    [["Flour", "Water", "Sugar", "Yeast", "Salt"]],
    [["Noodles (flour, palm oil)", "Seasoning"]],
    [["Pasta", "Tomato sauce"]],
    [["Bread", "Butter"]],
  ])("%j → Caution, not Good match (was Good match 94)", (ingredients) => {
    const a = assess(product({ ingredients }), gluten);
    expect(a.status).toBe("caution");
    expect(a.evidence[0]?.code).toBe("possible");
  });

  it.each([
    [["Rice flour", "Water"]],
    [["Cassava flour"]],
    [["Corn flour", "Sugar"]],
    [["Unripe plantain flour"]],
    [["Rice noodles", "Salt"]],
    [["Buckwheat flour"]],
    [["Gluten-free flour"]],
  ])("%j has no gluten caution", (ingredients) => {
    expect(assess(product({ ingredients }), gluten).status).toBe("scored");
  });

  it("still says Not suitable when wheat is named", () => {
    expect(assess(product({ ingredients: ["Wheat flour"] }), gluten).status).toBe("not_suitable");
  });
});

describe("H1: a condition adds emphasis, it never hides a nutrient", () => {
  const cube = product({
    name: "Seasoning cube",
    ingredients: ["Salt", "Monosodium glutamate", "Palm fat", "Starch"],
    nutr: { energy_kcal: 250, fat_g: 15, saturates_g: 7, sugars_g: 0.5, salt_g: 55 },
  });

  it("caps a stock cube for diabetes (was Good match 80, general 42)", () => {
    const a = assess(cube, needs(["diabetes"]));
    expect(a.score).toBeLessThanOrEqual(DEFAULT_RULES.redCap);
    expect(matchLabel(a)).toBe("Poor match");
    expect(a.evidence.some((e) => e.text.startsWith("High salt"))).toBe(true);
  });

  it("doesn't rate 40 g sugar and 30 g fat Good for high blood pressure (was 93)", () => {
    const p = product({ nutr: { energy_kcal: 500, fat_g: 30, saturates_g: null, sugars_g: 40, salt_g: 0.1 } });
    expect(matchLabel(assess(p, needs(["hypertension"])))).not.toBe("Good match");
  });

  it("checks the sugar in cola for every condition (hypertension and cholesterol were 100)", () => {
    const cola = product({
      kind: "drink",
      ingredients: ["Carbonated water", "Sugar", "Phosphoric acid", "Caffeine"],
      nutr: { energy_kcal: 42, fat_g: 0, saturates_g: 0, sugars_g: 10.6, salt_g: 0.01 },
    });
    for (const c of ["hypertension", "cholesterol", "kidney", "heart"]) expect(assess(cola, needs([c])).score!).toBeLessThan(100);
  });

  it("a personal score is never Good when the general score finds a nutrient twice the high level", () => {
    const nutrient = fc.constantFrom("fat_g", "saturates_g", "sugars_g", "salt_g");
    const condition = fc.subarray(["hypertension", "diabetes", "weight", "cholesterol", "heart", "kidney", "fatty_liver"]);
    fc.assert(
      fc.property(nutrient, condition, fc.boolean(), (n, cs, drink) => {
        const kind = drink ? "drink" : "food";
        const high = DEFAULT_RULES.thresholds[kind][n][1];
        // Saturated fat can't exceed total fat (that record would be "Data under review").
        const fat = n === "saturates_g" ? high * 2 : 0;
        const p = product({ kind, nutr: { energy_kcal: 10, fat_g: fat, saturates_g: 0, sugars_g: 0, salt_g: 0, [n]: high * 2 } });
        const a = assess(p, needs(cs));
        // A sugary drink with diabetes or weight loss is Not suitable: no score at all (fix list 2026-11-28 P1-1).
        expect(a.score ?? 0).toBeLessThanOrEqual(DEFAULT_RULES.redCap);
      }),
    );
  });
});

describe("H2: a better option is never worse for everyone", () => {
  it("doesn't swap a salty soup for a sugar bomb for high blood pressure", () => {
    const soup = product({ id: "soup", nutr: { energy_kcal: 120, fat_g: 1, saturates_g: 0.5, sugars_g: 2, salt_g: 1.4 } });
    const sugar = product({ id: "sugar", nutr: { energy_kcal: 480, fat_g: 25, saturates_g: 1.4, sugars_g: 45, salt_g: 0.1 } });
    expect(alternatives(soup, [sugar], needs(["hypertension"]))).toEqual([]);
  });

  it("every alternative has a general score at least the scanned product's", () => {
    const profiles = [needs(["hypertension"]), needs(["diabetes"]), needs(["weight"]), needs(["kidney"]), NONE];
    for (const p of DEMO_PRODUCTS)
      for (const n of profiles) {
        const base = assess(p, n);
        if (base.score === null) continue;
        for (const alt of alternatives(p, DEMO_PRODUCTS, n)) expect(generalScore(alt.product)!).toBeGreaterThanOrEqual(generalScore(p)!);
      }
  });
});

describe("H3: options are at least a Moderate match", () => {
  const poor = product({ id: "poor", nutr: { energy_kcal: 450, fat_g: 20, saturates_g: 9, sugars_g: 3, salt_g: 1.6 } });

  it("not for a Not suitable product (was a Poor match 30 listed as healthier)", () => {
    const peanut = product({ id: "pn", ingredients: ["Wheat flour", "Groundnut oil"] });
    expect(assess(peanut, needs(["hypertension"], ["peanut"])).status).toBe("not_suitable");
    expect(alternatives(peanut, [poor], needs(["hypertension"], ["peanut"]))).toEqual([]);
  });

  it("not for a Not enough data product", () => {
    const blank = product({ id: "b", nutr: { energy_kcal: null, fat_g: null, saturates_g: null, sugars_g: null, salt_g: null } });
    expect(alternatives(blank, [poor], needs(["hypertension"]))).toEqual([]);
    expect(unverifiedOptions(blank, [{ ...poor, verified: false }], needs(["hypertension"]))).toEqual([]);
  });

  it("holds for every demo product and profile", () => {
    for (const p of DEMO_PRODUCTS)
      for (const n of [needs(["hypertension"], ["fish"]), needs(["diabetes"]), needs([], ["lactose"]), NONE])
        for (const alt of [...alternatives(p, DEMO_PRODUCTS, n), ...unverifiedOptions(p, DEMO_PRODUCTS, n)])
          expect(alt.assessment.score!).toBeGreaterThanOrEqual(MIN_ALTERNATIVE_SCORE);
  });
});

describe("H4: one red value keeps a product below Good", () => {
  it("a juice with 12 g sugar per 100 ml isn't Good (was Good 84)", () => {
    const juice = product({
      kind: "drink",
      ingredients: ["Water", "Sugar", "Orange juice concentrate"],
      nutr: { energy_kcal: 48, fat_g: 0, saturates_g: 0, sugars_g: 12, salt_g: 0 },
    });
    const a = assess(juice, NONE);
    expect(a.score).toBe(DEFAULT_RULES.anyRedCap);
    expect(a.capped).toBe(true);
    expect(matchLabel(a)).toBe("Moderate match");
    expect(a.evidence.find((e) => e.code === "capped")?.text).toMatch(/sugar is high/);
  });

  it("bonuses can't lift it back to Good", () => {
    const juice = product({
      kind: "drink",
      fibre_g: 5,
      protein_g: 10,
      nutr: { energy_kcal: 48, fat_g: 0, saturates_g: 0, sugars_g: 12, salt_g: 0 },
    });
    expect(assess(juice, NONE).score).toBe(DEFAULT_RULES.anyRedCap);
  });

  it("for any profile, a red scored nutrient means no Good match", () => {
    const nutrient = fc.constantFrom("fat_g", "saturates_g", "sugars_g", "salt_g");
    const condition = fc.subarray(["hypertension", "diabetes", "weight", "cholesterol", "heart", "kidney", "fatty_liver"]);
    fc.assert(
      fc.property(nutrient, condition, fc.boolean(), fc.double({ min: 1.01, max: 1.99, noNaN: true }), (n, cs, drink, x) => {
        const kind = drink ? "drink" : "food";
        const v = DEFAULT_RULES.thresholds[kind][n][1] * x;
        // Saturated fat can't exceed total fat (that record would be "Data under review").
        const p = product({ kind, nutr: { energy_kcal: 10, fat_g: n === "saturates_g" ? v : 0, saturates_g: 0, sugars_g: 0, salt_g: 0, [n]: v } });
        expect(assess(p, needs(cs)).score ?? 0).toBeLessThan(75);
      }),
    );
  });

  it("is a rules setting, validated against redCap", () => {
    const ok = validateRulesConfig({ ...DEFAULT_RULES, anyRedCap: 60 }, DEFAULT_RULES);
    expect(ok.ok && ok.rules.anyRedCap).toBe(60);
    expect(validateRulesConfig({ ...DEFAULT_RULES, anyRedCap: 30 }, DEFAULT_RULES).ok).toBe(false);
    const old = validateRulesConfig({ ...DEFAULT_RULES, anyRedCap: undefined }, { ...DEFAULT_RULES, anyRedCap: undefined });
    expect(old.ok && old.rules.anyRedCap).toBe(70);
  });
});

describe("H5: the allergy reason only when an allergy check failed", () => {
  const ok = product({ id: "ok", ingredients: ["Herbs", "Salt"], nutr: { energy_kcal: 0, fat_g: 0, saturates_g: 0, sugars_g: 0, salt_g: 0.2 } });

  it("not after a kidney Caution from potassium salt", () => {
    const kcl = product({ id: "kcl", ingredients: ["Potassium chloride", "Salt"], nutr: { energy_kcal: 0, fat_g: 0, saturates_g: 0, sugars_g: 0, salt_g: 40 } });
    const [alt] = alternatives(kcl, [ok], needs(["kidney"]));
    expect(alt?.reasons).not.toContain("Passes your allergy and intolerance checks");
    expect(alt?.reasons).toContain("No potassium salt");
  });

  it("still after an allergen or a may-contain warning", () => {
    const seafood = product({ id: "sea", ingredients: ["Salt", "Crayfish powder"], nutr: { energy_kcal: 0, fat_g: 0, saturates_g: 0, sugars_g: 0, salt_g: 1 } });
    expect(alternatives(seafood, [ok], needs([], ["crustaceans"]))[0]?.reasons[0]).toBe("Passes your allergy and intolerance checks");
    const trace = product({ id: "tr", mayContain: "May contain peanuts", nutr: { energy_kcal: 0, fat_g: 0, saturates_g: 0, sugars_g: 0, salt_g: 2 } });
    expect(alternatives(trace, [ok], needs([], ["peanut"]))[0]?.reasons[0]).toBe("Passes your allergy and intolerance checks");
  });
});

describe("stored rules versions get the new safety words", () => {
  const stored = (): RulesConfig => {
    const gluten = DEFAULT_RULES.lexicons.gluten;
    const tree = DEFAULT_RULES.lexicons.tree_nuts;
    return {
      ...DEFAULT_RULES,
      version: "2026.11.4",
      lexicons: {
        ...DEFAULT_RULES.lexicons,
        gluten: { ...gluten, possible: ["oat", "oats"], exclusions: ["gluten-free"] },
        tree_nuts: { ...tree, terms: tree.terms.filter((t) => t !== "tree nut") },
      },
    };
  };

  it("adds built-in terms, possible terms and exclusions a published version lacks", () => {
    const up = validateRulesConfig(upgradeRulesConfig(JSON.parse(JSON.stringify(stored()))), DEFAULT_RULES);
    expect(up.ok).toBe(true);
    if (!up.ok) return;
    expect(up.rules.lexicons.gluten.possible).toContain("flour");
    expect(up.rules.lexicons.gluten.exclusions).toContain("rice flour");
    expect(up.rules.lexicons.tree_nuts.terms).toContain("tree nut");
    expect(assess(product({ ingredients: ["Flour"] }), needs([], ["gluten"]), up.rules).status).toBe("caution");
    expect(up.rules.version).toBe("2026.11.4");
  });

  it("keeps what an admin added and never turns a stored term into an exclusion", () => {
    const s = stored();
    const custom = { ...s, lexicons: { ...s.lexicons, gluten: { ...s.lexicons.gluten, terms: [...s.lexicons.gluten.terms, "rice flour"] } } };
    const up = upgradeRulesConfig(JSON.parse(JSON.stringify(custom))) as RulesConfig;
    expect(up.lexicons.gluten.terms).toContain("rice flour");
    expect(up.lexicons.gluten.exclusions).not.toContain("rice flour");
  });
});
