import { describe, expect, it } from "vitest";
import { DEFAULT_RULES, labelFlags, nextRulesVersion, rulesImpact, unusualForCategory, validateRulesConfig, type RulesConfig } from "../src";
import { DEMO_PRODUCTS } from "../src/fixtures";

type Loose = { version: string; lexicons: Record<string, Record<string, unknown>>; thresholds: Record<string, Record<string, unknown>> };
const clone = (r: RulesConfig) => JSON.parse(JSON.stringify(r)) as RulesConfig;

describe("label plausibility flags (D2)", () => {
  const ok = { kind: "food" as const, basis: "100g" as const, energyKcal: 460, fat: 18, saturates: 8, sugars: 3, salt: 2.8, carbs: 65, protein: 9 };

  it("passes a consistent label", () => expect(labelFlags(ok)).toEqual([]));

  it("catches a decimal slip (1.2 g read as 12 g) via energy and the 100 g limit", () => {
    const flags = labelFlags({ ...ok, fat: 180 });
    expect(flags.map((f) => f.field)).toEqual(expect.arrayContaining(["fat", "energyKcal"]));
  });

  it("names the field: saturates > fat, sugars > carbs, salt vs sodium, kJ vs kcal", () => {
    expect(labelFlags({ ...ok, saturates: 20 }).map((f) => f.field)).toContain("saturates");
    expect(labelFlags({ ...ok, sugars: 70 }).map((f) => f.field)).toContain("sugars");
    expect(labelFlags({ ...ok, salt: 2.8, sodium: 0.4 }).map((f) => f.field)).toContain("salt");
    expect(labelFlags({ ...ok, salt: 2.75, sodium: 1.1 })).toEqual([]);
    expect(labelFlags({ ...ok, energyKj: 460 }).map((f) => f.field)).toContain("energyKj");
  });

  it("needs a serving size for per-serving values", () => {
    expect(labelFlags({ kind: "food", basis: "serving", sugars: 3 }).map((f) => f.field)).toEqual(["servingSize"]);
  });

  it("flags values far from the category", () => {
    const salts = [1.8, 2.1, 2.4, 2.8, 3.0, 2.5];
    expect(unusualForCategory("salt_g", 28, salts, "Instant noodles")).toMatch(/Much higher/);
    expect(unusualForCategory("salt_g", 0.2, salts, "Instant noodles")).toMatch(/Much lower/);
    expect(unusualForCategory("salt_g", 2.2, salts, "Instant noodles")).toBeNull();
    expect(unusualForCategory("salt_g", 28, [2, 3], "x")).toBeNull();
  });
});

describe("rules editor validation (A4)", () => {
  it("accepts the current rules with a new version", () => {
    const r = validateRulesConfig({ ...clone(DEFAULT_RULES), version: "2026.11.3" }, DEFAULT_RULES);
    expect(r.ok).toBe(true);
  });

  it("refuses removing an allergen, empty term lists, bad thresholds and injection-looking terms", () => {
    const bad = clone(DEFAULT_RULES) as unknown as Loose;
    delete bad.lexicons.peanut;
    bad.lexicons.milk!.terms = [];
    bad.thresholds.food!.salt_g = [2, 1];
    bad.lexicons.soy!.terms = ["soy", "<script>"];
    bad.lexicons.egg!.exclusions = ["egg"];
    const r = validateRulesConfig(bad, DEFAULT_RULES);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    const all = r.errors.join(" | ");
    expect(all).toMatch(/peanut.*can't be removed/);
    expect(all).toMatch(/milk terms: needs at least 1/);
    expect(all).toMatch(/food salt_g/);
    expect(all).toMatch(/<script>/);
    expect(all).toMatch(/both a term and an exclusion/);
  });

  it("keeps labels and kinds from the previous version (not editable)", () => {
    const edit = clone(DEFAULT_RULES) as unknown as Loose;
    edit.version = "2026.11.3";
    edit.lexicons.milk!.kind = "intolerance";
    const r = validateRulesConfig(edit, DEFAULT_RULES);
    expect(r.ok && r.rules.lexicons.milk.kind).toBe("allergy");
  });

  it("numbers versions", () => {
    expect(nextRulesVersion("2026.11.2", new Date("2026-11-20"))).toBe("2026.11.3");
    expect(nextRulesVersion("2026.11.9", new Date("2026-12-01"))).toBe("2026.12.1");
  });
});

describe("impact preview (A4)", () => {
  it("reports no change for identical rules", () => {
    const r = rulesImpact(DEMO_PRODUCTS, DEFAULT_RULES, clone(DEFAULT_RULES));
    expect(r.profiles.every((p) => p.changed === 0)).toBe(true);
    expect(r.generalChanged).toBe(0);
  });

  it("counts products that become stricter when a word is added", () => {
    const after = clone(DEFAULT_RULES);
    after.lexicons.sesame = { ...after.lexicons.sesame, terms: [...after.lexicons.sesame.terms, "spices"] };
    const r = rulesImpact(DEMO_PRODUCTS, DEFAULT_RULES, after);
    const sesame = r.profiles.find((p) => p.key === "sensitivity:sesame")!;
    expect(sesame.changed).toBe(3); // the three noodles list "Spices"
    expect(sesame.stricter).toBe(3);
    expect(sesame.examples[0]!.after).toBe("Not suitable");
    expect(r.profiles.find((p) => p.key === "sensitivity:fish")!.changed).toBe(0);
  });

  it("counts score changes when a threshold moves", () => {
    const after = clone(DEFAULT_RULES);
    (after.thresholds.food as Record<string, readonly [number, number]>).salt_g = [0.1, 0.5];
    const r = rulesImpact(DEMO_PRODUCTS, DEFAULT_RULES, after);
    expect(r.profiles.find((p) => p.key === "condition:hypertension")!.changed).toBeGreaterThan(0);
  });
});
