import { describe, expect, it } from "vitest";
import { interpretAvoidWord, interpretAvoidWords, LEXICONS, SIGNAL_LEXICONS, type WordLists } from "../src";

/** The profile side without a model: what the profile form says back about a typed avoid word. */

const lists: WordLists = (l) => (l.kind === "sensitivity" ? LEXICONS[l.id] : SIGNAL_LEXICONS[l.id]);
const read = (w: string) => interpretAvoidWord(w, lists);

describe("a name of a concept is understood", () => {
  it("as before", () => {
    expect(read("groundnut")).toEqual({ word: "groundnut", kind: "understood", checkedAs: ["peanut"] });
    expect(read(" Shellfish ")).toEqual({ word: "Shellfish", kind: "understood", checkedAs: ["crustaceans", "molluscs"] });
    expect(read("pork").kind).toBe("understood");
    expect(read("cashew nuts").kind).toBe("understood");
  });
});

describe("a near miss is offered, never applied", () => {
  const cases: [string, string][] = [
    ["penut", "peanut"],
    ["peanutt", "peanut"],
    ["glutten", "gluten"],
    ["diary", "dairy"],
    ["sesami", "sesame"],
    ["shelfish", "shellfish"],
    ["plam oil", "palm oil"],
    ["alchohol", "alcohol"],
    ["mustad", "mustard"],
  ];
  for (const [typed, name] of cases)
    it(`"${typed}" → "${name}"`, () => {
      const r = read(typed);
      expect(r).toMatchObject({ kind: "replace", suggest: name, why: "spelling" });
      if (r.kind === "replace") expect(r.checkedAs.length).toBeGreaterThan(0);
    });

  it("close to a less common name: the everyday name is offered instead", () => {
    expect(read("arachide")).toEqual({ word: "arachide", kind: "replace", suggest: "peanut", checkedAs: ["peanut"], why: "meaning" });
    // One edit is a typo: the word they meant is offered.
    expect(read("groudnut")).toEqual({ word: "groudnut", kind: "replace", suggest: "groundnut", checkedAs: ["peanut"], why: "spelling" });
  });

  it("short words and other foods are left alone", () => {
    for (const w of ["beet", "fig", "rice", "mead", "pear", "onion", "carrot", "garlic", "tomato", "mango", "yam", "okra", "beans", "plantain", "pepper"])
      expect(read(w).kind, w).toBe("unknown");
  });
});

describe("one item of a ticked-box list", () => {
  it("is named, with the list it belongs to", () => {
    expect(read("prawn")).toEqual({ word: "prawn", kind: "member", sensitivity: "crustaceans", label: "crustaceans" });
    expect(read("prawns")).toMatchObject({ kind: "member", sensitivity: "crustaceans" });
    expect(read("butter")).toMatchObject({ kind: "member", sensitivity: "milk" });
    expect(read("cheese")).toMatchObject({ kind: "member", sensitivity: "milk" });
    expect(read("tuna")).toMatchObject({ kind: "member", sensitivity: "fish" });
    expect(read("tofu")).toMatchObject({ kind: "member", sensitivity: "soy" });
    expect(read("semolina")).toMatchObject({ kind: "member", sensitivity: "gluten" });
    expect(read("tahini")).toMatchObject({ kind: "member", sensitivity: "sesame" });
    expect(read("coffee")).toMatchObject({ kind: "member", sensitivity: "caffeine" });
  });
  it("not when the list's own exclusions say it only sounds like it", () => {
    expect(read("coconut milk").kind).toBe("unknown");
    expect(read("cocoa butter").kind).toBe("unknown");
    expect(read("peanut butter").kind).toBe("unknown");
    expect(read("nutmeg").kind).toBe("unknown");
  });
});

describe("a condition isn't an ingredient", () => {
  it("is pointed to its tick box", () => {
    expect(read("diabetic")).toEqual({ word: "diabetic", kind: "condition", condition: "diabetes", label: "diabetes" });
    expect(read("High blood pressure")).toMatchObject({ kind: "condition", condition: "hypertension" });
    expect(read("hypertention")).toMatchObject({ kind: "condition", condition: "hypertension" });
    expect(read("diabetis")).toMatchObject({ kind: "condition", condition: "diabetes" });
    expect(read("fatty liver")).toMatchObject({ kind: "condition", condition: "fatty_liver" });
    // Typed as an avoid word, "salt" would rule out nearly every product.
    expect(read("salt")).toMatchObject({ kind: "condition", condition: "hypertension" });
    expect(read("sodium")).toMatchObject({ kind: "condition", condition: "hypertension" });
  });
  it("kidney and liver alone are foods", () => {
    expect(read("kidney").kind).toBe("unknown");
    expect(read("liver").kind).toBe("unknown");
  });
});

it("reads a list, skipping blanks", () => {
  expect(interpretAvoidWords(["groundnut", " ", "penut", "onion"], lists).map((r) => r.kind)).toEqual(["understood", "replace", "unknown"]);
});
