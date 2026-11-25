import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  assess,
  DEFAULT_RULES,
  evaluateSignals,
  isUnchecked,
  joinPrecautions,
  MIN_SCORED_NUTRIENTS,
  parseIngredients,
  stripNutritionPanel,
  upgradeRulesConfig,
  validateRulesConfig,
  type HealthNeeds,
  type Product,
  type RulesConfig,
} from "../src";

/**
 * Regression tests for the medium findings of the 2026-11-20 recommendation audit (M1–M10).
 * Each case is the input that showed the problem; the comment gives the result before the fix.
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
const needs = (conditions: string[] = [], sensitivities: string[] = []): HealthNeeds =>
  ({ conditions, sensitivities, customAvoid: [] }) as unknown as HealthNeeds;
const NONE = needs();
const water = (o: Partial<Product>): Product =>
  product({
    name: "Table water",
    categoryId: "water",
    kind: "drink",
    packSize: 750,
    ingredients: [],
    nutr: { energy_kcal: null, fat_g: null, saturates_g: null, sugars_g: null, salt_g: null },
    ...o,
  });

describe("M1: a nutrition panel pasted into the ingredients isn't read as ingredients", () => {
  const crackers = (extra: string) => product({ ingredients: ["Wheat flour", "Vegetable oil", "Salt", extra] });

  it.each(["Trans fat: 0g", "Trans Fat 0 g", "trans fatty acids 0.0g", "Trans fat <0.5g", "Trans fats - 0 g"])(
    "%j doesn't count as trans fat (was −20 for heart disease)",
    (t) => {
      expect(assess(crackers(t), needs(["heart"])).penalty).toBe(0);
    },
  );

  it("an actual trans fat amount still counts", () => {
    expect(assess(crackers("Trans fat 2g"), needs(["heart"])).penalty).toBe(20);
  });

  it("panel sugars aren't 'the second ingredient'", () => {
    const p = product({ ingredients: ["Water", "Sugars 10g", "Flavouring"], nutr: { energy_kcal: 40, fat_g: 0, saturates_g: 0, sugars_g: 10, salt_g: 0 } });
    expect(assess(p, needs(["diabetes"])).evidence.some((e) => /second ingredient/.test(e.text))).toBe(false);
  });

  it("strips panel entries but keeps ingredients and percentages", () => {
    expect(stripNutritionPanel("Nutrition facts: Total fat 5g, Sodium 200mg, Energy 450 kcal").replace(/[\s,:]+/g, " ").trim()).toBe("");
    expect(stripNutritionPanel("Salt (2%), sugar, palm oil")).toBe("Salt (2%), sugar, palm oil");
  });
});

describe("M2: vitamin phosphates aren't phosphate additives", () => {
  const kidney = needs(["kidney"]);
  it.each(["Riboflavin-5'-phosphate", "riboflavin 5'-phosphate sodium", "Pyridoxal 5'-phosphate", "Pyridoxal phosphate", "Thiamine pyrophosphate", "Sodium ascorbyl phosphate"])(
    "%j in fortified flour takes nothing off for kidney disease (was −15)",
    (v) => {
      expect(assess(product({ ingredients: ["Wheat flour", `Vitamins (${v}, niacin)`, "Iron"] }), kidney).penalty).toBe(0);
    },
  );

  it.each(["Sodium phosphate", "Disodium phosphate", "Phosphoric acid", "E450", "Calcium phosphate"])("%j still counts", (v) => {
    expect(assess(product({ ingredients: ["Wheat flour", v] }), kidney).penalty).toBe(15);
  });
});

describe("M3: alcohol means drinking alcohol", () => {
  const liver = needs(["fatty_liver"]);
  it.each(["Flavouring (benzyl alcohol)", "Rum flavour", "Rum and raisin flavour", "Brandy essence", "Wine vinegar"])(
    "%j doesn't make it Caution for fatty liver (was Caution)",
    (t) => {
      expect(assess(product({ ingredients: ["Sugar", t] }), liver).status).toBe("scored");
    },
  );

  it.each(["Rum (5%)", "Wine", "Ethyl alcohol", "Beer"])("%j still does", (t) => {
    expect(assess(product({ ingredients: ["Sugar", t] }), liver).status).toBe("caution");
  });
});

describe("M4: a hydrogenated fat counts once", () => {
  it("as possible trans fat, not again as a processing marker (was −15 for heart disease)", () => {
    const margarine = product({ ingredients: ["Hydrogenated vegetable oil", "Water", "Salt", "Emulsifier (E471)", "Flavouring"] });
    const a = assess(margarine, needs(["heart"]));
    expect(a.penalty).toBe(10);
    expect(a.flags).toEqual(["trans_fat"]);
  });

  it("'fully hydrogenated' is neither trans fat nor a processing marker (was −5)", () => {
    const p = product({ ingredients: ["Fully hydrogenated palm oil", "Emulsifier", "Flavouring"] });
    expect(assess(p, NONE).penalty).toBe(0);
  });

  it("three other kinds of marker still make it highly processed", () => {
    const p = product({ ingredients: ["Hydrogenated oil", "Emulsifier (E471)", "Flavouring", "Monosodium glutamate"] });
    expect(evaluateSignals(p, NONE, DEFAULT_RULES).flags).toEqual(["trans_fat", "ultra_processed"]);
  });
});

describe("M5: water isn't 'Recommended' to someone limiting salt when its sodium is high or unknown", () => {
  const soda = water({ name: "Soda water", ingredients: ["Carbonated water", "Sodium bicarbonate"] });

  it.each(["hypertension", "kidney", "heart"])("soda water with no sodium value, for %s, is capped below Good (was 100)", (c) => {
    const a = assess(soda, needs([c]));
    expect(a.score).toBe(DEFAULT_RULES.anyRedCap);
    expect(a.capped).toBe(true);
    expect(a.evidence.some((e) => e.text.startsWith("Recommended") || e.code === "positive")).toBe(false);
  });

  it("a mineral water over 200 mg sodium per litre is too (salt 0.1 g/100 ml = 400 mg/l)", () => {
    const salty = water({ name: "Mineral water", nutr: { energy_kcal: 0, fat_g: 0, saturates_g: 0, sugars_g: 0, salt_g: 0.1 } });
    const a = assess(salty, needs(["hypertension"]));
    expect(a.score).toBe(DEFAULT_RULES.anyRedCap);
    expect(a.evidence.find((e) => e.code === "capped")?.text).toMatch(/200 mg of sodium/);
  });

  it("low-sodium water, plain still water and anyone not limiting salt still get 100", () => {
    const low = water({ nutr: { energy_kcal: 0, fat_g: 0, saturates_g: 0, sugars_g: 0, salt_g: 0.002 } });
    expect(assess(low, needs(["hypertension"])).score).toBe(100);
    expect(assess(water({}), needs(["hypertension"])).score).toBe(100);
    expect(assess(soda, needs(["diabetes"])).score).toBe(100);
    expect(assess(soda, NONE).score).toBe(100);
  });
});

describe("M6: one or two nutrients can't make a Good match", () => {
  it("with the built-in rules a scored result always rests on at least 3 nutrients", () => {
    const v = fc.option(fc.double({ min: 0, max: 50, noNaN: true }), { nil: null });
    const condition = fc.subarray(["hypertension", "diabetes", "weight", "cholesterol", "heart", "kidney", "fatty_liver"]);
    fc.assert(
      fc.property(v, v, v, v, v, condition, (energy_kcal, fat_g, saturates_g, sugars_g, salt_g, cs) => {
        const p = product({ name: "Biscuit", nutr: { energy_kcal, fat_g, saturates_g, sugars_g, salt_g } });
        const a = assess(p, needs(cs));
        if (a.score === null) return;
        const known = ["fat_g", "saturates_g", "sugars_g", "salt_g"].filter((n) => p.nutr[n as keyof Product["nutr"]] !== null);
        expect(known.length).toBeGreaterThanOrEqual(MIN_SCORED_NUTRIENTS);
      }),
    );
  });

  it("whatever the rules: a looser missing-data limit still caps a 1-nutrient score below Good", () => {
    const loose = { ...DEFAULT_RULES, missingWeightLimit: 10 } as RulesConfig;
    const p = product({ nutr: { energy_kcal: null, fat_g: null, saturates_g: null, sugars_g: null, salt_g: 0.1 } });
    const a = assess(p, needs(["hypertension"]), loose);
    expect(a.score).toBe(DEFAULT_RULES.anyRedCap);
    expect(a.evidence.find((e) => e.code === "capped")?.text).toMatch(/only 1 of the nutrients/);
  });

  it("plain water with a partial panel is still 100, not capped", () => {
    expect(assess(water({ nutr: { energy_kcal: 0, fat_g: null, saturates_g: null, sugars_g: null, salt_g: 0 } }), NONE).score).toBe(100);
  });
});

describe("M7: results say when the allergy checks couldn't run", () => {
  it("unchecked with no list or an unreadable list, for someone with allergies", () => {
    expect(assess(product({ ingredients: [] }), needs([], ["milk"])).unchecked).toBe(true);
    expect(assess(product({ ingredients: ["Farine de blé", "sucre", "lait"] }), needs([], ["egg"])).unchecked).toBe(true);
  });

  it("not unchecked when the list was read, or for someone with nothing to check", () => {
    expect(assess(product({}), needs([], ["milk"])).unchecked).toBe(false);
    expect(assess(product({ ingredients: [] }), NONE).unchecked).toBe(false);
    expect(assess(water({}), needs([], ["milk"])).unchecked).toBe(false);
  });

  it("reads older stored results from their evidence", () => {
    const old = assess(product({ ingredients: [] }), needs([], ["milk"]));
    const stored = { ...old, unchecked: undefined };
    expect(isUnchecked(stored)).toBe(true);
    expect(isUnchecked({ evidence: [{ code: "missing_blocking", text: "No salt value on record, and this score depends on it." }] })).toBe(false);
  });
});

describe("M8: precautionary statements in the ingredient text are traces", () => {
  it("are taken out of the list and kept as 'may contain'", () => {
    const p = parseIngredients("Wheat flour (may contain soy), salt, sugar. May contain traces of nuts. Made in a factory that also handles peanuts.");
    expect(p.items.map((i) => i.name)).toEqual(["Wheat flour", "salt", "sugar"]);
    expect(p.mayContain).toBe("May contain soy. May contain traces of nuts. Made in a factory that also handles peanuts");
  });

  it("are found inside an allergy statement too (Foodinfo puts them there)", () => {
    const p = parseIngredients("Wheat flour, salt. Allergy advice: contains Wheat, Soya. May contain milk");
    expect(p.advice).toBe("Allergy advice: contains Wheat, Soya");
    expect(p.mayContain).toBe("May contain milk");
  });

  it("give Caution for the trace, Not suitable for what's contained", () => {
    const p = parseIngredients("Wheat flour, salt. Allergy advice: contains Wheat, Soya. May contain milk");
    const prod = product({ ingredients: p.items.map((i) => i.text), allergyAdvice: p.advice, mayContain: joinPrecautions("", p.mayContain) });
    expect(assess(prod, needs([], ["milk"])).status).toBe("caution");
    expect(assess(prod, needs([], ["milk"])).evidence[0]?.code).toBe("trace");
    expect(assess(prod, needs([], ["soy"])).status).toBe("not_suitable");
  });

  it("join with the stored text without repeats", () => {
    expect(joinPrecautions("May contain milk.", "may contain milk", "May contain nuts")).toBe("May contain milk. May contain nuts");
    expect(joinPrecautions("", undefined, null)).toBe("");
  });
});

describe("M9: stored rules versions get the built-in signal words and effects", () => {
  type Loose = Record<string, Record<string, Record<string, unknown>>> & { version: string };
  const stored = (): Record<string, unknown> => {
    const c = JSON.parse(JSON.stringify(DEFAULT_RULES)) as Loose;
    c.version = "2026.11.4";
    c.signals!.phosphate!.exclusions = [];
    c.signals!.alcohol!.exclusions = ["sugar alcohol"];
    delete c.signalEffects!.kidney!.potassium_additive;
    delete c.positives!.packNoteMaxSize;
    return c;
  };

  it("adds signal exclusions a published version lacks", () => {
    const up = validateRulesConfig(upgradeRulesConfig(stored()), DEFAULT_RULES);
    expect(up.ok).toBe(true);
    if (!up.ok) return;
    expect(up.rules.signals!.phosphate.exclusions).toContain("pyridoxal phosphate");
    expect(up.rules.signals!.alcohol.exclusions).toContain("benzyl alcohol");
    expect(assess(product({ ingredients: ["Flour", "Riboflavin-5'-phosphate"] }), needs(["kidney"]), up.rules).penalty).toBe(0);
  });

  it("merges effects per signal, so a stored need keeps the newer signals", () => {
    const up = upgradeRulesConfig(stored()) as RulesConfig;
    expect(up.signalEffects!.kidney.potassium_additive?.caution).toBe(true);
    expect(up.signalEffects!.kidney.phosphate?.penalty).toBe(15);
    expect(up.positives!.packNoteMaxSize).toEqual(DEFAULT_RULES.positives!.packNoteMaxSize);
  });

  it("every result records the engine that produced it", () => {
    const up = validateRulesConfig(upgradeRulesConfig(stored()), DEFAULT_RULES);
    if (!up.ok) throw new Error("invalid");
    const a = assess(product({}), NONE, up.rules);
    expect(a.rulesVersion).toBe("2026.11.4");
    expect(a.engineVersion).toBe(DEFAULT_RULES.version);
  });
});

describe("M10: per-pack notes only for single-serve packs, with honest sugar wording", () => {
  const diabetes = needs(["diabetes"]);
  const flour = product({ packSize: 500, carbs_g: 76, nutr: { energy_kcal: 340, fat_g: 1, saturates_g: 0.2, sugars_g: 1, salt_g: 0 } });

  it("no 'whole pack' note for a 500 g bag of flour (was '380 g of carbohydrate')", () => {
    expect(assess(flour, diabetes).evidence.some((e) => e.text.startsWith("A whole pack"))).toBe(false);
  });

  it("still for a 70 g noodle pack and a 500 ml drink", () => {
    expect(assess({ ...flour, packSize: 70 }, diabetes).evidence.some((e) => e.text.startsWith("A whole pack (70 g)"))).toBe(true);
    const drink = product({ kind: "drink", packSize: 500, nutr: { energy_kcal: 40, fat_g: 0, saturates_g: 0, sugars_g: 10, salt_g: 0 } });
    const t = assess(drink, diabetes).evidence.map((e) => e.text);
    expect(t.some((x) => x.startsWith("A whole pack (500 ml) has about 50 g of sugars: 100% of the 50 g daily limit for free sugars."))).toBe(true);
    expect(t.some((x) => /including any from milk or fruit/.test(x))).toBe(true);
  });

  it("an older stored single pack-size limit still works", () => {
    const old = { ...DEFAULT_RULES, positives: { ...DEFAULT_RULES.positives!, packNoteMaxSize: 600 } } as RulesConfig;
    expect(assess(flour, diabetes, old).evidence.some((e) => e.text.startsWith("A whole pack (500 g)"))).toBe(true);
  });
});
