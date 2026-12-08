import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  alternatives,
  assess,
  generalScore,
  MIN_ALTERNATIVE_SCORE,
  recommend,
  unverifiedOptions,
  wantsBetterOption,
  type HealthNeeds,
  type Product,
} from "../src";
import { DEMO_PRODUCTS } from "../src/fixtures";

/**
 * The recommendation pipeline (recommend): one pass that returns both tiers, always says why
 * an option is offered, and says why when there are none. The eligibility rules themselves are
 * covered by golden.test.ts and the audit tests; these cover what the pipeline adds.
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
const NO_PANEL = { energy_kcal: null, fat_g: null, saturates_g: null, sugars_g: null, salt_g: null };
const POOR = { energy_kcal: 480, fat_g: 25, saturates_g: 12, sugars_g: 30, salt_g: 2 };
const FAIR = { energy_kcal: 300, fat_g: 10, saturates_g: 3, sugars_g: 10, salt_g: 0.8 };

describe("recommend: the same answer as the two tiers it replaces", () => {
  const profiles = [NONE, needs(["hypertension"]), needs(["diabetes"]), needs(["hypertension"], ["crustaceans"]), needs([], ["milk"])];
  it("verified = alternatives(), unverified = what unverifiedOptions() fills the list with", () => {
    for (const p of DEMO_PRODUCTS)
      for (const n of profiles) {
        const rec = recommend(p, DEMO_PRODUCTS, n);
        const alts = alternatives(p, DEMO_PRODUCTS, n);
        expect(rec.verified).toEqual(alts);
        expect(rec.unverified).toEqual(unverifiedOptions(p, DEMO_PRODUCTS, n, undefined, 3 - alts.length));
      }
  });
  it("never returns more than the limit over both tiers, verified first", () => {
    const scanned = product({ id: "s", nutr: POOR });
    const pool = ["a", "b", "c"].flatMap((id) => [product({ id: `v${id}` }), product({ id: `u${id}`, verified: false })]);
    const rec = recommend(scanned, pool, NONE);
    expect(rec.verified.map((a) => a.product.id)).toEqual(["va", "vb", "vc"]);
    expect(rec.unverified).toEqual([]);
    const two = recommend(scanned, pool.slice(0, 4), NONE, undefined, { limit: 3 });
    expect(two.verified).toHaveLength(2);
    expect(two.unverified).toHaveLength(1);
  });
});

describe("recommend: says why there are no options", () => {
  const scanned = product({ id: "s", nutr: POOR });
  const peanut = needs([], ["peanut"]);
  const cases: [string, Product, Product[], HealthNeeds, string][] = [
    ["not in a category", product({ id: "s", categoryId: "uncategorised" }), [product({ id: "a", categoryId: "uncategorised" })], NONE, "no_category"],
    ["alone in its category", scanned, [scanned, product({ id: "a", categoryId: "other" })], NONE, "no_candidates"],
    ["only a drink to compare a food with", scanned, [product({ id: "a", kind: "drink" })], NONE, "no_candidates"],
    ["the others have no ingredient list", scanned, [product({ id: "a", ingredients: [] })], NONE, "no_usable_data"],
    ["the others have a list we can't read", scanned, [product({ id: "a", ingredients: ["Farine de blé", "lait", "sucre"] })], NONE, "no_usable_data"],
    ["the others contain the allergen", scanned, [product({ id: "a", ingredients: ["Peanuts"] })], peanut, "none_pass_checks"],
    ["the others are Poor matches too", scanned, [product({ id: "a", nutr: { ...POOR, sugars_g: 20 } })], NONE, "none_good_enough"],
    ["the others aren't clearly better", product({ id: "s", nutr: FAIR }), [product({ id: "a", nutr: { ...FAIR, sugars_g: 9 } })], NONE, "none_better"],
  ];
  for (const [name, p, pool, n, reason] of cases)
    it(`${name}: ${reason}`, () => {
      const rec = recommend(p, pool, n);
      expect([rec.verified, rec.unverified]).toEqual([[], []]);
      expect(rec.empty).toBe(reason);
    });

  it("better products that aren't verified: only when the unverified tier is left out", () => {
    const pool = [product({ id: "u", verified: false })];
    expect(recommend(scanned, pool, NONE, undefined, { includeUnverified: false }).empty).toBe("unverified_only");
    const rec = recommend(scanned, pool, NONE);
    expect(rec.empty).toBeNull();
    expect(rec.unverified.map((a) => a.product.id)).toEqual(["u"]);
  });

  it("the funnel counts what each stage left", () => {
    const pool = [
      product({ id: "noList", ingredients: [] }),
      product({ id: "allergen", ingredients: ["Peanuts"] }),
      product({ id: "poor", nutr: { ...POOR, sugars_g: 20 } }),
      product({ id: "good" }),
      product({ id: "other", categoryId: "other" }),
    ];
    const rec = recommend(scanned, pool, peanut);
    expect(rec.funnel).toEqual({ pool: 4, usable: 3, passChecks: 2, goodEnough: 1, better: 1 });
    expect(rec.verified.map((a) => a.product.id)).toEqual(["good"]);
  });
});

describe("recommend: every option says why", () => {
  it("with nothing to compare, it says what is good about the option", () => {
    // Before: a scanned product with no panel on record got options with no reason at all.
    const scanned = product({ id: "s", nutr: NO_PANEL });
    const [alt] = alternatives(scanned, [product({ id: "a" })], needs(["hypertension"]));
    expect(alt?.reasons[0]).toBe("Low salt: 0.1 g per 100 g");
    expect(alt?.reasons).toHaveLength(3);
  });
  it("with no low value either, it names the match", () => {
    const scanned = product({ id: "s", nutr: NO_PANEL });
    // Just above every "low" level: a Good match with no low value to name.
    const amber = product({ id: "a", nutr: { energy_kcal: 200, fat_g: 3.5, saturates_g: 1.6, sugars_g: 5.5, salt_g: 0.35 } });
    expect(alternatives(scanned, [amber], NONE)[0]?.reasons).toEqual(["Good match for most people"]);
    expect(alternatives(scanned, [amber], needs(["elderly"]))[0]?.reasons).toEqual(["Good match for your needs"]);
    // Rules 2026.12.1: a Moderate match isn't offered beside a product with no score.
    const moderate = product({ id: "m", nutr: { energy_kcal: 200, fat_g: 5, saturates_g: 2, sugars_g: 8, salt_g: 0.5 } });
    expect(alternatives(scanned, [moderate], NONE)).toEqual([]);
  });
  it("comparisons still come first when there are any", () => {
    const [alt] = alternatives(product({ id: "s", nutr: POOR }), [product({ id: "a" })], NONE);
    expect(alt?.reasons.every((r) => /% less /.test(r))).toBe(true);
  });
  it("no option is ever returned without a reason (property over the demo catalogue)", () => {
    const pool = [...DEMO_PRODUCTS, ...DEMO_PRODUCTS.map((p) => ({ ...p, id: `${p.id}-blank`, nutr: NO_PANEL }))];
    for (const p of pool)
      for (const n of [NONE, needs(["diabetes"]), needs(["kidney"], ["milk"])]) {
        const rec = recommend(p, pool, n);
        for (const alt of [...rec.verified, ...rec.unverified]) expect(alt.reasons.length).toBeGreaterThan(0);
      }
  });
});

describe("recommend: ranking", () => {
  const scanned = product({ id: "s", name: "Chicken Noodles", nutr: POOR });
  it("equal scores: the product most like the scanned one first, then by id", () => {
    const beef = product({ id: "a", name: "Beef Noodles" });
    const chicken = product({ id: "b", name: "Spicy Chicken Noodles" });
    const plain = product({ id: "c", name: "Oats" });
    expect(alternatives(scanned, [beef, plain, chicken], NONE).map((a) => a.product.id)).toEqual(["b", "a", "c"]);
  });
  it("a higher score always wins over a closer name", () => {
    const closer = product({ id: "a", name: "Chicken Noodles", nutr: { ...FAIR } });
    const better = product({ id: "b", name: "Oats" });
    expect(alternatives(scanned, [closer, better], NONE).map((a) => a.product.id)).toEqual(["b", "a"]);
  });
  it("is the same whatever order the candidates come in (property)", () => {
    const pool = ["Beef Noodles", "Chicken Noodles Lite", "Oats", "Veg Noodles", "Chicken Soup"].map((name, i) =>
      product({ id: `c${i}`, name, verified: i % 2 === 0, ...(i === 3 ? { nutr: FAIR } : {}) }),
    );
    const ids = (r: ReturnType<typeof recommend>) => [...r.verified, ...r.unverified].map((a) => a.product.id);
    const expected = ids(recommend(scanned, pool, NONE));
    fc.assert(
      fc.property(fc.shuffledSubarray(pool, { minLength: pool.length }), (shuffled) => {
        expect(ids(recommend(scanned, shuffled, NONE))).toEqual(expected);
      }),
    );
  });
  it("keeps the guarantees: at least a Moderate match, never worse for everyone", () => {
    for (const p of DEMO_PRODUCTS)
      for (const n of [NONE, needs(["hypertension"]), needs(["weight"])]) {
        const rec = recommend(p, DEMO_PRODUCTS, n);
        for (const alt of [...rec.verified, ...rec.unverified]) {
          expect(alt.assessment.score!).toBeGreaterThanOrEqual(MIN_ALTERNATIVE_SCORE);
          if (assess(p, n).score !== null) expect(generalScore(alt.product)!).toBeGreaterThanOrEqual(generalScore(p)!);
        }
      }
  });
});

describe("wantsBetterOption", () => {
  it("is false only for a Good match with nothing to be careful about", () => {
    expect(wantsBetterOption({ status: "scored", score: 75 })).toBe(false);
    expect(wantsBetterOption({ status: "scored", score: 74 })).toBe(true);
    expect(wantsBetterOption({ status: "caution", score: 94 })).toBe(true);
    expect(wantsBetterOption({ status: "not_suitable", score: null })).toBe(true);
    expect(wantsBetterOption({ status: "insufficient", score: null })).toBe(true);
  });
});
