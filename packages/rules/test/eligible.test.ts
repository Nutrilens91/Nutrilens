import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { eligible, present, rankByScore, recommend, type Eligible, type HealthNeeds, type Product } from "../src";
import { DEMO_PRODUCTS } from "../src/fixtures";

/**
 * The gate / sort / presentation split of recommend() (ML recommender guide, Procedure 1).
 * What it must guarantee: whatever orders the candidates, only a product the gate allowed is
 * ever offered.
 */

const needs = (conditions: string[] = [], sensitivities: string[] = []): HealthNeeds =>
  ({ conditions, sensitivities, customAvoid: [] }) as unknown as HealthNeeds;

const PROFILES: HealthNeeds[] = [
  needs(),
  needs(["hypertension"]),
  needs(["diabetes"]),
  needs(["weight"]),
  needs(["kidney"]),
  needs(["diabetes", "hypertension"]),
  needs([], ["milk"]),
  needs(["hypertension"], ["peanut"]),
  needs(["diabetes"], ["lactose"]),
];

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
const POOR = { energy_kcal: 480, fat_g: 25, saturates_g: 12, sugars_g: 30, salt_g: 2 };

/** What recommend() answered before the split, recorded on 2026-12-05: [product, profile, verified, unverified, empty]. */
const BEFORE: [string, number, string[], string[], string | null][] = [
  ["noodles", 0, ["noodlesC", "noodlesB"], [], null],
  ["noodles", 1, ["noodlesC", "noodlesB"], [], null],
  ["noodles", 2, ["noodlesC", "noodlesB"], [], null],
  ["noodles", 3, ["noodlesC"], [], null],
  ["noodles", 4, ["noodlesC", "noodlesB"], [], null],
  ["noodles", 5, ["noodlesC", "noodlesB"], [], null],
  ["noodles", 6, ["noodlesC", "noodlesB"], [], null],
  ["noodles", 7, ["noodlesC", "noodlesB"], [], null],
  ["noodles", 8, ["noodlesC", "noodlesB"], [], null],
  ["noodlesB", 0, ["noodlesC"], [], null],
  ["noodlesB", 1, ["noodlesC"], [], null],
  ["noodlesB", 2, [], [], "none_better"],
  ["noodlesB", 3, ["noodlesC"], [], null],
  ["noodlesB", 4, ["noodlesC"], [], null],
  ["noodlesB", 5, [], [], "none_better"],
  ["noodlesB", 6, ["noodlesC"], [], null],
  ["noodlesB", 7, ["noodlesC"], [], null],
  ["noodlesB", 8, [], [], "none_better"],
  ["noodlesC", 0, [], [], "none_better"],
  ["noodlesC", 1, [], [], "none_better"],
  ["noodlesC", 2, [], [], "none_better"],
  ["noodlesC", 3, [], [], "none_pass_checks"],
  ["noodlesC", 4, [], [], "none_better"],
  ["noodlesC", 5, [], [], "none_better"],
  ["noodlesC", 6, [], [], "none_better"],
  ["noodlesC", 7, [], [], "none_better"],
  ["noodlesC", 8, [], [], "none_better"],
  ["malt", 0, ["maltB"], [], null],
  ["malt", 1, ["maltB"], [], null],
  ["malt", 2, [], [], "none_pass_checks"],
  ["malt", 3, ["maltB"], [], null],
  ["malt", 4, ["maltB"], [], null],
  ["malt", 5, [], [], "none_pass_checks"],
  ["malt", 6, ["maltB"], [], null],
  ["malt", 7, ["maltB"], [], null],
  ["malt", 8, [], [], "none_pass_checks"],
  ["maltB", 0, [], [], "none_better"],
  ["maltB", 1, [], [], "none_better"],
  ["maltB", 2, [], [], "none_pass_checks"],
  ["maltB", 3, [], [], "none_pass_checks"],
  ["maltB", 4, [], [], "none_better"],
  ["maltB", 5, [], [], "none_pass_checks"],
  ["maltB", 6, [], [], "none_pass_checks"],
  ["maltB", 7, [], [], "none_better"],
  ["maltB", 8, [], [], "none_pass_checks"],
  ["maltC", 0, ["maltB"], [], null],
  ["maltC", 1, ["maltB"], [], null],
  ["maltC", 2, [], [], "none_pass_checks"],
  ["maltC", 3, ["maltB"], [], null],
  ["maltC", 4, ["maltB"], [], null],
  ["maltC", 5, [], [], "none_pass_checks"],
  ["maltC", 6, ["maltB"], [], null],
  ["maltC", 7, ["maltB"], [], null],
  ["maltC", 8, [], [], "none_pass_checks"],
];

describe("pool: category", () => {
  it("eligible() + rankByScore() + present() answers what recommend() answered before the split", () => {
    for (const [id, profile, verified, unverified, empty] of BEFORE) {
      const p = DEMO_PRODUCTS.find((x) => x.id === id)!;
      const n = PROFILES[profile]!;
      const r = eligible(p, DEMO_PRODUCTS, n);
      const rec = present(p, r, rankByScore(r.eligible), n);
      expect([id, profile, rec.verified.map((a) => a.product.id), rec.unverified.map((a) => a.product.id), rec.empty]).toEqual([id, profile, verified, unverified, empty]);
      expect(rec).toEqual(recommend(p, DEMO_PRODUCTS, n));
    }
  });

  it("says why nothing is eligible, with the funnel", () => {
    const scanned = product({ id: "s", nutr: POOR });
    expect(eligible(scanned, [], needs()).empty).toBe("no_candidates");
    expect(eligible(product({ id: "s", categoryId: "uncategorised" }), [product({ id: "a" })], needs()).empty).toBe("no_category");
    const r = eligible(scanned, [product({ id: "a" }), product({ id: "b", ingredients: [] })], needs());
    expect(r.empty).toBeNull();
    expect(r.funnel).toMatchObject({ pool: 2, usable: 1, better: 1 });
    expect(r.eligible.map((e) => e.product.id)).toEqual(["a"]);
  });

  it("rankByScore() returns a new list and leaves its input alone", () => {
    const scanned = product({ id: "s", nutr: POOR });
    const r = eligible(scanned, [product({ id: "b" }), product({ id: "a" })], needs());
    const before = r.eligible.map((e) => e.product.id);
    const ranked = rankByScore(r.eligible);
    expect(ranked).not.toBe(r.eligible);
    expect(r.eligible.map((e) => e.product.id)).toEqual(before);
    expect(ranked.map((e) => e.product.id)).toEqual(["a", "b"]);
  });
});

describe("present(): the order comes from outside, the list never does", () => {
  const scanned = product({ id: "s", nutr: POOR });
  const pool = ["a", "b", "c", "d", "e"].map((id, i) => product({ id, verified: i % 2 === 0 }));

  it("for any shuffle of eligible, every product it returns is in eligible", () => {
    const r = eligible(scanned, pool, needs());
    const allowed = new Set(r.eligible.map((e) => e.product.id));
    expect(allowed.size).toBe(5);
    fc.assert(
      fc.property(fc.shuffledSubarray(r.eligible, { minLength: 0 }), fc.integer({ min: 0, max: 6 }), (order, limit) => {
        const rec = present(scanned, r, order, needs(), undefined, { limit });
        const out = [...rec.verified, ...rec.unverified].map((a) => a.product.id);
        expect(out.every((id) => allowed.has(id))).toBe(true);
        expect(new Set(out).size).toBe(out.length);
        expect(out.length).toBeLessThanOrEqual(limit);
      }),
    );
  });

  it("keeps the order it was given within each tier", () => {
    const r = eligible(scanned, pool, needs());
    const order = ["e", "c", "a", "d", "b"].map((id) => r.eligible.find((e) => e.product.id === id)!);
    const rec = present(scanned, r, order, needs(), undefined, { limit: 5 });
    expect(rec.verified.map((a) => a.product.id)).toEqual(["e", "c", "a"]);
    expect(rec.unverified.map((a) => a.product.id)).toEqual(["d", "b"]);
  });

  it("drops an entry the gate didn't allow, and one that comes twice", () => {
    const r = eligible(scanned, pool, needs());
    const a = r.eligible.find((e) => e.product.id === "a")!;
    const stranger: Eligible = { ...a, product: product({ id: "not-eligible" }) };
    // A demo product, one of another kind, one not sold here: none passed the gate.
    const bad: Eligible[] = [stranger, { ...a, product: product({ id: "demo", demo: true }) }, { ...a, product: product({ id: "drink", kind: "drink" }) }];
    const rec = present(scanned, r, [...bad, a, a], needs(), undefined, { limit: 10 });
    expect([...rec.verified, ...rec.unverified].map((x) => x.product.id)).toEqual(["a"]);
  });

  it("uses the gate's own record of a candidate, not the caller's copy", () => {
    const r = eligible(scanned, pool, needs());
    const a = r.eligible.find((e) => e.product.id === "a")!;
    const forged: Eligible = { ...a, assessment: { ...a.assessment, score: 100 }, product: { ...a.product, verified: true, name: "Forged" } };
    const rec = present(scanned, r, [forged], needs());
    expect(rec.verified[0]!.product.name).toBe("Test product");
    expect(rec.verified[0]!.assessment.score).toBe(a.assessment.score);
  });

  it("an empty order from a non-empty gate is 'unverified_only', never an invented option", () => {
    const r = eligible(scanned, pool, needs());
    const rec = present(scanned, r, [], needs());
    expect([...rec.verified, ...rec.unverified]).toEqual([]);
    expect(rec.empty).toBe("unverified_only");
  });
});

describe("pool: wide", () => {
  const scanned = product({ id: "s", nutr: POOR });
  const others = [
    product({ id: "same" }),
    product({ id: "other-category", categoryId: "elsewhere" }),
    product({ id: "drink", categoryId: "elsewhere", kind: "drink" }),
    product({ id: "demo", categoryId: "elsewhere", demo: true }),
    product({ id: "abroad", categoryId: "elsewhere", soldInNigeria: false }),
    product({ id: "no-list", categoryId: "elsewhere", ingredients: [] }),
    product({ id: "worse", categoryId: "elsewhere", nutr: POOR }),
    scanned,
  ];

  it("drops only the same-category clause", () => {
    expect(eligible(scanned, others, needs()).eligible.map((e) => e.product.id)).toEqual(["same"]);
    const wide = eligible(scanned, others, needs(), undefined, { pool: "wide" });
    expect(wide.eligible.map((e) => e.product.id).sort()).toEqual(["other-category", "same"]);
  });

  it("never lets through another kind, a demo product or one not sold in Nigeria", () => {
    const arb = fc.record({
      kind: fc.constantFrom<"food" | "drink">("food", "drink"),
      demo: fc.boolean(),
      soldInNigeria: fc.constantFrom(true, false, undefined),
      categoryId: fc.constantFrom("test", "elsewhere", "uncategorised"),
      verified: fc.boolean(),
    });
    fc.assert(
      fc.property(fc.array(arb, { maxLength: 12 }), fc.constantFrom(...PROFILES), (specs, n) => {
        const candidates = specs.map((s, i) => product({ ...s, id: `c${i}` }));
        const r = eligible(scanned, candidates, n, undefined, { pool: "wide" });
        const rec = present(scanned, r, rankByScore(r.eligible), n, undefined, { limit: 12 });
        for (const a of [...rec.verified, ...rec.unverified]) {
          expect(a.product.kind).toBe(scanned.kind);
          expect(a.product.demo).not.toBe(true);
          expect(a.product.soldInNigeria).not.toBe(false);
          expect(a.product.id).not.toBe(scanned.id);
          expect(a.assessment.status).toBe("scored");
        }
      }),
    );
  });

  it("an unfiled product gets options only when candidates were passed in", () => {
    const unfiled = product({ id: "s", categoryId: "uncategorised", nutr: POOR });
    expect(eligible(unfiled, [], needs(), undefined, { pool: "wide" }).empty).toBe("no_category");
    expect(eligible(unfiled, [product({ id: "a" })], needs(), undefined, { pool: "wide" }).eligible.map((e) => e.product.id)).toEqual(["a"]);
    expect(eligible(unfiled, [product({ id: "a" })], needs()).empty).toBe("no_category");
  });

  it("near matches stay in the scanned product's own category", () => {
    const r = eligible(scanned, others, needs(), undefined, { pool: "wide" });
    expect(r.usable.every((q) => q.categoryId === scanned.categoryId)).toBe(true);
  });
});
