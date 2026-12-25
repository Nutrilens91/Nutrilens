import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  alternatives,
  assess,
  DEFAULT_RULES,
  evaluateSignals,
  generalScore,
  normaliseLabel,
  scoreWith,
  upgradeRulesConfig,
  validateRulesConfig,
  weightsFor,
  type ConditionId,
  type HealthNeeds,
  type Product,
} from "../src";

const base: Product = {
  id: "x", name: "X", brand: "B", categoryId: "c", categoryName: "C", kind: "food", packSize: 1000,
  verified: true, completeness: 6, mayContain: "", ingredients: ["Water"],
  nutr: { sugars_g: 1, fat_g: 1, saturates_g: 1, salt_g: 0.1, energy_kcal: 100 },
};
const with_ = (over: Partial<Product>): Product => ({ ...base, ...over });
const needs = (...conditions: ConditionId[]): HealthNeeds => ({ conditions, sensitivities: [] });
const NONE = needs();
const codes = (p: Product, n: HealthNeeds) => assess(p, n).evidence.map((e) => e.code);
const nutrientScore = (p: Product, n: HealthNeeds) => scoreWith(p, weightsFor(n)).score!;

describe("ingredient signals", () => {
  const pho = with_({ ingredients: ["Wheat flour", "Partially hydrogenated vegetable oil", "Salt"] });

  it("trans fat costs everyone points, and more with heart disease or high cholesterol", () => {
    const n0 = nutrientScore(pho, NONE);
    expect(assess(pho, NONE).score).toBe(n0 - 10);
    expect(assess(pho, needs("heart")).score).toBe(nutrientScore(pho, needs("heart")) - 20);
    expect(assess(pho, needs("cholesterol")).score).toBe(nutrientScore(pho, needs("cholesterol")) - 20);
    const a = assess(pho, needs("heart"));
    expect(a.flags).toEqual(["trans_fat"]);
    expect(a.evidence.find((e) => e.code === "ingredient")?.text).toMatch(/^Contains partially hydrogenated \(a source of industrial trans fat\)\. .*NAFDAC/);
  });

  it("fully hydrogenated and 'no trans fat' aren't trans fat; plain 'hydrogenated' is a possible source at half", () => {
    expect(assess(with_({ ingredients: ["Fully hydrogenated palm oil"] }), needs("heart")).flags).toEqual([]);
    expect(assess(with_({ ingredients: ["Sunflower oil (no trans fat)"] }), needs("heart")).flags).toEqual([]);
    const maybe = with_({ ingredients: ["Flour", "Hydrogenated vegetable fat"] });
    expect(assess(maybe, needs("heart")).score).toBe(nutrientScore(maybe, needs("heart")) - 10);
    expect(assess(maybe, needs("heart")).evidence.some((e) => /which may be a source of industrial trans fat/.test(e.text))).toBe(true);
  });

  it("phosphate additives matter for kidney disease only", () => {
    const p = with_({ ingredients: ["Chicken", "Water", "Stabiliser (E450i, E451)", "Salt"] });
    expect(assess(p, needs("kidney")).score).toBe(nutrientScore(p, needs("kidney")) - 15);
    expect(assess(p, needs("kidney")).flags).toEqual(["phosphate"]);
    expect(assess(p, needs("hypertension")).flags).toEqual([]);
    const soda = with_({ kind: "drink", ingredients: ["Carbonated water", "Sugar", "Phosphoric acid"] });
    expect(assess(soda, needs("kidney")).hits).toContain("phosphoric acid");
  });

  it("potassium salt substitutes make the result Caution with kidney disease", () => {
    const p = with_({ ingredients: ["Potassium chloride", "Salt", "Spices"] });
    expect(assess(p, needs("kidney")).status).toBe("caution");
    expect(assess(p, needs("kidney")).score).not.toBeNull();
    expect(assess(p, needs("hypertension")).status).toBe("scored");
  });

  it("alcohol is Caution with fatty liver; wine vinegar and sugar alcohols aren't alcohol", () => {
    expect(assess(with_({ ingredients: ["Cream", "Rum (2%)"] }), needs("fatty_liver")).status).toBe("caution");
    expect(assess(with_({ ingredients: ["Red wine vinegar", "Sugar alcohols"] }), needs("fatty_liver")).status).toBe("scored");
  });

  it("added fructose costs most with fatty liver", () => {
    const p = with_({ kind: "drink", ingredients: ["Water", "High fructose corn syrup", "Citric acid"] });
    const drop = (n: HealthNeeds) => nutrientScore(p, n) - assess(p, n).score!;
    expect(drop(needs("fatty_liver"))).toBe(10);
    expect(drop(needs("diabetes"))).toBe(5);
    expect(drop(NONE)).toBe(0);
  });

  it("highly processed needs 3 different kinds of marker, counted once per kind", () => {
    const two = with_({ ingredients: ["Flour", "Emulsifier (E471)", "Flavouring"] });
    expect(assess(two, NONE).flags).toEqual([]);
    const three = with_({ ingredients: ["Flour", "Emulsifier (E471)", "Flavouring", "Modified starch"] });
    const a = assess(three, NONE);
    expect(a.flags).toEqual(["ultra_processed"]);
    expect(a.evidence.find((e) => e.code === "ingredient")?.text).toMatch(/^Highly processed: contains flavouring, modified starch, emulsifier\./);
    expect(nutrientScore(three, needs("weight")) - assess(three, needs("weight")).score!).toBe(8);
  });

  it("caffeine and sweeteners are information only", () => {
    const p = with_({ kind: "drink", ingredients: ["Water", "Caffeine", "Sucralose"] });
    for (const n of [needs("hypertension"), needs("weight")]) {
      expect(assess(p, n).score).toBe(nutrientScore(p, n));
      expect(codes(p, n)).toContain("note");
    }
  });

  it("several conditions take the strongest effect per signal, not the sum", () => {
    const n = needs("heart", "cholesterol");
    expect(assess(pho, n).score).toBe(nutrientScore(pho, n) - 20);
  });

  it("does nothing without an ingredient list", () => {
    const r = evaluateSignals(with_({ ingredients: [] }), needs("kidney", "heart"), DEFAULT_RULES);
    expect(r.penalty).toBe(0);
    expect(r.concerns).toEqual([]);
  });

  it("explains sugar by its place in the list, or says none is added", () => {
    const sweet = with_({ ingredients: ["Flour", "Sugar", "Palm oil"], nutr: { ...base.nutr, sugars_g: 30 } });
    expect(assess(sweet, needs("diabetes")).evidence.map((e) => e.text)).toContain(
      "Sugar is the second ingredient. Ingredients are listed by weight, largest first.",
    );
    const milky = with_({ ingredients: ["Milk", "Cocoa"], nutr: { ...base.nutr, sugars_g: 8 } });
    expect(assess(milky, needs("diabetes")).evidence.some((e) => e.text.startsWith("No added sugar is listed"))).toBe(true);
    expect(assess(sweet, NONE).evidence.some((e) => e.text.includes("second ingredient"))).toBe(false);
  });
});

describe("positive nutrients", () => {
  it("fibre adds 3 at 3 g and 6 at 6 g per 100 g", () => {
    const s0 = assess(base, NONE).score!;
    expect(assess(with_({ fibre_g: 3 }), NONE).score).toBe(Math.min(100, s0 + 3));
    const low = with_({ nutr: { ...base.nutr, salt_g: 1.2 } });
    const l0 = assess(low, NONE).score!;
    expect(assess({ ...low, fibre_g: 6.5 }, NONE).score).toBe(l0 + 6);
    expect(assess({ ...low, fibre_g: 6.5 }, NONE).evidence.at(-1)).toEqual({ code: "positive", text: "High in fibre: 6.5 g per 100 g." });
  });

  it("a carbohydrate-to-fibre ratio of 10:1 or better counts as wholegrain quality", () => {
    const p = with_({ carbs_g: 60, fibre_g: 2.5, nutr: { ...base.nutr, salt_g: 1.2 } });
    expect(assess(p, NONE).bonus).toBe(0);
    expect(assess({ ...p, fibre_g: 6.5 }, NONE).bonus).toBe(6);
    expect(assess({ ...p, carbs_g: 25 }, NONE).bonus).toBe(3);
  });

  it("protein counts by share of calories, but not with kidney disease", () => {
    const p = with_({ protein_g: 10, nutr: { ...base.nutr, energy_kcal: 150, salt_g: 1.2 } }); // 27% of energy
    expect(assess(p, NONE).bonus).toBe(3);
    expect(assess(p, needs("kidney")).bonus).toBe(0);
    expect(assess(p, needs("kidney")).evidence.some((e) => e.text.startsWith("High in protein (27% of calories). Kidney diets"))).toBe(true);
  });

  it("a bonus never lifts a capped score above the red cap", () => {
    const sweet = with_({ fibre_g: 10, protein_g: 20, nutr: { ...base.nutr, sugars_g: 24, saturates_g: 0 } }); // just red: 54 before the cap
    const a = assess(sweet, needs("diabetes"));
    expect(a.capped).toBe(true);
    expect(a.score).toBe(DEFAULT_RULES.redCap);
  });
});

describe("portion notes", () => {
  it("say how much of the daily salt limit one single pack gives", () => {
    const p = with_({ packSize: 70, nutr: { ...base.nutr, salt_g: 2.8 } });
    expect(assess(p, needs("hypertension")).evidence.map((e) => e.text)).toContain(
      // Against this person's own limit (3.75 g with high blood pressure), as "For you, today" does.
      "A whole pack (70 g) has about 2 g of salt: 52% of your 3.75 g daily limit.",
    );
    expect(assess({ ...p, packSize: 1000 }, needs("hypertension")).evidence.some((e) => e.text.startsWith("A whole pack"))).toBe(false);
  });

  it("give carbohydrate per pack for diabetes (carb counting)", () => {
    const p = with_({ kind: "drink", packSize: 330, carbs_g: 13, nutr: { ...base.nutr, sugars_g: 12 } });
    expect(assess(p, needs("diabetes")).evidence.map((e) => e.text)).toContain("A whole pack (330 ml) has about 43 g of carbohydrate, 40 g of it sugars.");
  });
});

describe("invariants (property)", () => {
  const prodArb = fc.record({
    sugars_g: fc.double({ min: 0, max: 80, noNaN: true }),
    fat_g: fc.double({ min: 0, max: 80, noNaN: true }),
    saturates_g: fc.double({ min: 0, max: 40, noNaN: true }),
    salt_g: fc.double({ min: 0, max: 10, noNaN: true }),
    energy_kcal: fc.double({ min: 1, max: 900, noNaN: true }),
  });
  const extraArb = fc.record({
    fibre_g: fc.option(fc.double({ min: 0, max: 30, noNaN: true }), { nil: null }),
    protein_g: fc.option(fc.double({ min: 0, max: 40, noNaN: true }), { nil: null }),
    carbs_g: fc.option(fc.double({ min: 0, max: 90, noNaN: true }), { nil: null }),
  });
  const ingArb = fc.subarray(["Wholewheat flour", "Partially hydrogenated oil", "Sugar", "E450", "Potassium chloride", "Emulsifier (E471)", "Flavouring", "Modified starch", "Rum", "Glucose-fructose syrup"]);
  const needsArb = fc.subarray([...(["hypertension", "diabetes", "weight", "cholesterol", "heart", "kidney", "fatty_liver"] as const)]).map((c) => needs(...c));

  it("stays within 0–100, and adjustments stay within their limits", () => {
    fc.assert(
      fc.property(prodArb, extraArb, ingArb, needsArb, (nutr, extra, ingredients, n) => {
        const a = assess(with_({ nutr, ...extra, ingredients: ingredients.length ? ingredients : ["Water"] }), n);
        // Random values are often impossible (saturates above fat): those are "Data under review", unscored.
        if (a.underReview) return;
        expect(a.score!).toBeGreaterThanOrEqual(0);
        expect(a.score!).toBeLessThanOrEqual(100);
        expect(a.bonus!).toBeLessThanOrEqual(DEFAULT_RULES.positives!.maxBonus);
        expect(a.penalty!).toBeLessThanOrEqual(DEFAULT_RULES.positives!.maxPenalty);
        // Two caps since 2026.11.6: 45 (priority or extreme nutrient) and 70 (any red value).
        if (a.capped) expect(a.score!).toBeLessThanOrEqual(DEFAULT_RULES.anyRedCap!);
      }),
    );
  });

  it("more fibre never lowers the score", () => {
    fc.assert(
      fc.property(prodArb, extraArb, needsArb, fc.double({ min: 0, max: 10, noNaN: true }), (nutr, extra, n, more) => {
        const p = with_({ nutr, ...extra });
        const q = { ...p, fibre_g: (p.fibre_g ?? 0) + more };
        if (p.fibre_g === null) return; // unknown → known isn't "more"
        const [aq, ap] = [assess(q, n), assess(p, n)];
        if (aq.underReview || ap.underReview) return;
        expect(aq.score!).toBeGreaterThanOrEqual(ap.score!);
      }),
    );
  });

  it("the general score is the needs-free assessment", () => {
    fc.assert(
      fc.property(prodArb, extraArb, ingArb, (nutr, extra, ingredients) => {
        const p = with_({ nutr, ...extra, ingredients });
        expect(generalScore(p)).toBe(assess(p, NONE).score);
      }),
    );
  });
});

describe("alternatives", () => {
  it("name the ingredient concern the better option doesn't have, and more fibre", () => {
    const mk = (id: string, ingredients: string[], fibre_g: number | null): Product => ({
      ...base, id, categoryId: "test-biscuits", ingredients, fibre_g, nutr: { ...base.nutr, salt_g: 1.2 },
    });
    const scanned = mk("a", ["Flour", "Partially hydrogenated vegetable oil", "Sugar"], 1);
    const better = mk("b", ["Wholewheat flour", "Sunflower oil", "Sugar"], 7);
    const [alt] = alternatives(scanned, [scanned, better], needs("heart"));
    expect(alt?.product.id).toBe("b");
    expect(alt?.reasons).toEqual(["No partially hydrogenated oil", "More fibre: 7 g per 100 g"]);
  });
});

describe("rules versions", () => {
  it("older stored versions get the built-in signals; a draft keeps edited word lists", () => {
    const { signals, signalEffects, positives, ...old } = DEFAULT_RULES;
    void signals; void signalEffects; void positives;
    const up = upgradeRulesConfig({ ...old, version: "2026.11.4" }) as typeof DEFAULT_RULES;
    expect(up.signals?.phosphate.terms).toContain("e450*");
    expect(up.positives).toEqual(DEFAULT_RULES.positives);

    const edited = { ...DEFAULT_RULES, version: "2026.11.6", signals: { ...DEFAULT_RULES.signals, alcohol: { terms: ["alcohol", "burukutu"] } } };
    const v = validateRulesConfig(edited, DEFAULT_RULES);
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.rules.signals?.alcohol.terms).toEqual(["alcohol", "burukutu"]);
      expect(v.rules.signalEffects).toBe(DEFAULT_RULES.signalEffects);
    }
    expect(validateRulesConfig({ ...edited, signals: { nonsense: { terms: ["x"] } } }, DEFAULT_RULES).ok).toBe(false);
  });

  it("fibre is normalised from per-serving like the other values", () => {
    const n = normaliseLabel({ kind: "food", basis: "serving", servingSize: 30, fibre: 1.5 });
    expect(n.fibre_g).toBe(5);
  });
});
