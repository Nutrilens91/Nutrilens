import { describe, expect, it } from "vitest";
import { assess, DEFAULT_RULES, generalScore, matchLabel, matchNodes, recommend, type HealthNeeds, type LabelReading, type Product } from "../src";

/**
 * A machine reading of a label the engine can't read itself (Product.reading). What it finds
 * counts; finding nothing is not a pass; the product is never offered as an option.
 */

const SPANISH = ["Harina de trigo", "azúcar", "aceite vegetal (girasol)", "leche en polvo", "cacahuetes", "sal"];
const READING: LabelReading = {
  language: "Spanish",
  ingredients: ["Wheat flour", "sugar", "vegetable oil (sunflower)", "milk powder", "peanuts", "salt"],
  mayContain: "May contain traces of sesame",
  allergyAdvice: "",
};
const product = (o: Partial<Product> = {}): Product => ({
  id: "p",
  name: "Galletas",
  brand: "Test",
  // Not "biscuits": 100 kcal per 100 g would be implausible there (rules 2026.11.26 category ranges).
  categoryId: "test-biscuits",
  categoryName: "Biscuits",
  kind: "food",
  packSize: 100,
  verified: false,
  completeness: 6,
  ingredients: SPANISH,
  mayContain: "",
  nutr: { energy_kcal: 100, fat_g: 1, saturates_g: 0.5, sugars_g: 1, salt_g: 0.1 },
  ...o,
});
const needs = (sensitivities: string[] = [], customAvoid: string[] = []): HealthNeeds => ({ conditions: [], sensitivities, customAvoid }) as unknown as HealthNeeds;

describe("a list in another language, with no reading", () => {
  it("can't be checked (unchanged)", () => {
    const a = assess(product(), needs(["milk"]));
    expect(matchLabel(a)).toBe("Not enough data");
    expect(a.evidence.some((e) => /is in Spanish, so it couldn't be fully checked/.test(e.text))).toBe(true);
  });
});

describe("with a machine reading", () => {
  const p = product({ reading: READING });

  it("an allergen the reading finds counts: Not suitable (was Not enough data)", () => {
    const a = assess(p, needs(["milk"]));
    expect(matchLabel(a)).toBe("Not suitable");
    expect(a.evidence[0]).toEqual({ code: "allergen", text: "Your health profile says you have a milk allergy. This product contains milk powder, so it isn't suitable for you." });
    expect(a.evidence.some((e) => /machine translation that NutriLens staff haven't confirmed yet\. Check the pack\./.test(e.text))).toBe(true);
    expect(a.unchecked).toBe(true);
    expect(matchLabel(assess(p, needs(["peanut"])))).toBe("Not suitable");
    expect(matchLabel(assess(p, needs([], ["groundnut"])))).toBe("Not suitable");
  });
  it("a trace in the reading is found too", () => {
    const a = assess(p, needs(["sesame"]));
    expect(a.evidence.some((e) => e.code === "trace")).toBe(true);
    expect(a.status).toBe("caution");
  });
  it("finding nothing is not a pass: still Not enough data, and it says why", () => {
    const a = assess(p, needs(["fish"]));
    expect(matchLabel(a)).toBe("Not enough data");
    expect(a.score).toBeNull();
    expect(a.unchecked).toBe(true);
    expect(a.evidence.some((e) => /machine translation that NutriLens staff haven't confirmed yet, which found none of them\. Check the pack\./.test(e.text))).toBe(true);
    expect(a.evidence.some((e) => e.code === "clear")).toBe(false);
  });
  it("with no allergies it is scored as before, with a note about the translation", () => {
    const a = assess(p, needs());
    expect(a.status).toBe("scored");
    expect(a.score).toBe(generalScore(product()));
    expect(a.evidence.some((e) => e.code === "note" && /read from a machine translation/.test(e.text))).toBe(true);
  });
  it("is never offered as an option, however good it looks", () => {
    const scanned = product({ id: "s", ingredients: ["Rice"], nutr: { energy_kcal: 480, fat_g: 25, saturates_g: 12, sugars_g: 30, salt_g: 2 } });
    const rec = recommend(scanned, [{ ...p, id: "a" }], needs());
    expect([...rec.verified, ...rec.unverified]).toEqual([]);
    expect(rec.empty).toBe("no_usable_data");
  });
  it("a reading is ignored when the list on record is readable", () => {
    const english = product({ ingredients: ["Rice", "Salt"], reading: READING });
    expect(matchLabel(assess(english, needs(["milk"])))).toBe("Good match");
  });
  it("an empty reading changes nothing", () => {
    const a = assess(product({ reading: { ...READING, ingredients: [] } }), needs(["milk"]));
    expect(matchLabel(a)).toBe("Not enough data");
    expect(a.evidence.some((e) => /machine translation/.test(e.text))).toBe(false);
  });
});

describe("matchNodes: each ingredient with its own sub-ingredients", () => {
  it("keeps which bracket a word belongs to", () => {
    expect(matchNodes(["Vegetable oil (sunflower, rapeseed)", "Seasoning (salt, fish sauce (anchovy, salt))", "Sugar"])).toEqual([
      "Vegetable oil, sunflower, rapeseed",
      "sunflower",
      "rapeseed",
      "Seasoning, salt, fish sauce",
      "salt",
      "fish sauce, anchovy, salt",
      "anchovy",
      "Sugar",
    ]);
  });
  it("leaves precautionary statements out", () => {
    expect(matchNodes(["Wheat flour (may contain soy)", "Salt"])).toEqual(["Wheat flour", "Salt"]);
  });
});

it("came in with rules version 2026.11.11", () => {
  expect(DEFAULT_RULES.version >= "2026.11.11").toBe(true);
});
