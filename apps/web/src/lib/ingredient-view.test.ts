import { describe, expect, it } from "vitest";
import type { HealthNeeds } from "@nutrilens/rules";
import { compoundView, conflictNames, conflictParts, withConflictParts } from "./ingredient-view";
import { ingredientChips, oilTypes } from "./view";

const CREAMER =
  "Coffee creamer [Glucose syrup, fully hydrogenated vegetable oil, acidity regulators(E340ii, E331iii, E452i),sodium caseinate (milk protein), Emulsifiers(E471, E472e), Anticaking agent (E170i), Salt]";
const milk: HealthNeeds = { conditions: [], sensitivities: ["milk"], customAvoid: [] };
const chips = (list: string[], needs: HealthNeeds) => ingredientChips({ ingredients: list } as never, needs);

describe("which part of an ingredient conflicts", () => {
  it("names the milk protein in the creamer, not the whole creamer", () => {
    const list = chips([CREAMER, "Sugar", "Instant coffee", "salt"], milk);
    expect(conflictNames(list)).toEqual(["Sodium caseinate (milk protein)"]);
    const v = compoundView(list[0]!)!;
    expect(v.name).toBe("Coffee creamer");
    expect(v.conflict).toBe(false);
    expect(v.pieces.filter((p) => p.conflict).map((p) => p.text)).toEqual(["sodium caseinate (milk protein)"]);
    // Nothing on the label is lost, and the spacing is put right.
    expect(v.pieces.map((p) => p.text).join("")).toBe(
      "Glucose syrup, fully hydrogenated vegetable oil, acidity regulators (E340ii, E331iii, E452i), sodium caseinate (milk protein), Emulsifiers (E471, E472e), Anticaking agent (E170i), Salt",
    );
  });

  it("the same for someone who typed milk as a word to avoid", () => {
    expect(conflictParts(CREAMER, { conditions: [], sensitivities: [], customAvoid: ["milk"] })).toEqual(["sodium caseinate (milk protein)"]);
  });

  it("a name that is only sometimes milk is still named when nothing inside settles it, or for another need", () => {
    const plain = "Coffee creamer (glucose syrup, hydrogenated palm oil, soy lecithin, anticaking agent)";
    expect(conflictParts(plain, milk)).toEqual(["Coffee creamer"]);
    expect([...conflictParts(plain, { ...milk, sensitivities: ["soy", "milk"] })].sort()).toEqual(["Coffee creamer", "soy lecithin"]);
  });

  it("a conflicting ingredient always names at least one part", () => {
    for (const name of ["Milk chocolate (sugar, cocoa butter, whole milk powder, emulsifier (soy lecithin))", "Whey powder", "Seasoning (salt, sugar, spice mix (pepper, onion, skimmed milk powder, garlic))", "Butter"]) {
      const parts = conflictParts(name, milk);
      expect(parts.length, name).toBeGreaterThan(0);
      const v = compoundView({ name, conflict: true, parts });
      if (v) expect(v.conflict || v.pieces.some((p) => p.conflict), name).toBe(true);
    }
  });

  it("finds a word the person avoids deep in the brackets", () => {
    const needs = { conditions: [], sensitivities: [], customAvoid: ["garlic"] };
    expect(conflictParts("Seasoning powder (salt, sugar, spice mix (black pepper, onion, garlic powder, turmeric))", needs)).toEqual(["garlic powder"]);
  });

  it("older stored results: the part is worked out from the same needs, else the ingredient is named without its brackets", () => {
    const old = [{ name: CREAMER, conflict: true }];
    expect(conflictNames(withConflictParts(old, milk))).toEqual(["Sodium caseinate (milk protein)"]);
    expect(conflictNames(old)).toEqual(["Coffee creamer"]);
    expect(compoundView(old[0]!)!.conflict).toBe(true);
    // The needs have changed: what was stored is left as it was.
    expect(withConflictParts(old, { ...milk, sensitivities: ["fish"] })).toEqual(old);
  });

  it("keeps a 'may contain' statement and short ingredients as they are written", () => {
    expect(compoundView({ name: "Wheat flour with added vitamins (iron, niacin) (may contain soy and sesame seeds)", conflict: false })).toBeNull();
    expect(compoundView({ name: "Flavour enhancer (E621)", conflict: false })).toBeNull();
  });
});

describe("oils and fats", () => {
  it("counts a hydrogenated vegetable oil once", () => {
    expect(oilTypes({ ingredients: [CREAMER] })).toEqual(["hydrogenated vegetable oil"]);
    expect(oilTypes({ ingredients: ["Partially hydrogenated vegetable oil"] })).toEqual(["partially hydrogenated oil (trans fat)"]);
    expect(oilTypes({ ingredients: ["Hydrogenated palm oil", "Vegetable oil"] })).toEqual(["hydrogenated fat", "palm oil", "vegetable oil (type not stated)"]);
  });
});
