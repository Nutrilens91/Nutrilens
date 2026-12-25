import { describe, expect, it } from "vitest";
import { alternatives, assess, generalScore, matchLabel, type HealthNeeds, type Product } from "../src";
import { DEMO_PRODUCTS, demoProduct } from "../src/fixtures";

const P = (id: string): Product => {
  const p = demoProduct(id);
  if (!p) throw new Error(`no fixture ${id}`);
  return p;
};
const needs = (n: Partial<HealthNeeds>): HealthNeeds => ({ conditions: [], sensitivities: [], ...n });

const SEAFOOD = ["fish", "crustaceans", "molluscs"] as const;
const HYP_SEA = needs({ conditions: ["hypertension"], sensitivities: SEAFOOD });
const DIAB = needs({ conditions: ["diabetes"] });
const LACT = needs({ sensitivities: ["lactose"] });
const NONE = needs({});
const WEIGHT = needs({ conditions: ["weight"] });

type Row = [id: string, status: string, score: number | null, alts: string];

/**
 * Expected results, matched against the revised prototype (2026-11-16). Rules 2026.11.5 adds
 * +3 to noodlesC, whose first ingredient is wholewheat flour (no fibre value on record).
 *
 * Rules 2026.11.6 (recommendation audit, 2026-11-20) changes, all intended:
 * - Condition weights add to the general ones (H1), so nutrients outside the condition count:
 *   noodles for diabetes 70 → 54 (red salt, fat and saturates were ignored), noodlesB for
 *   hypertension 58 → 62, small moves elsewhere.
 * - Any red value caps the score at 70, below Good (H4): the malt drink (12 g sugar per 100 ml,
 *   red) was "Good" at 80–96 and is now Moderate 70 for every profile without a stricter cap.
 * - Alternatives must be a Moderate match or better and no worse on the general score (H2, H3).
 *
 * Rules 2026.11.25 (fix plan, 2026-11-25) changes, all intended:
 * - For diabetes an option must itself be low in sugar (P0-02): the 4.5 g malt drink is no
 *   longer offered against the 12 g one.
 * - With no carbohydrate value on record the diabetes check is incomplete and capped at 70
 *   (P0-03, P2-27): noodlesC and noodlesB for diabetes 88/72 → 70.
 * - The "Zero Sugar Malt" fixture now has 0.5 g sugar (1.5 g isn't believable for "zero sugar",
 *   P0-05): 93/96 → 98/99/95.
 *
 * Rules 2026.12.5 (the product owner's decision of 2026-12-24): the "Zero Sugar Malt" has no
 * salt value. It is rated on the rest, at most Fair (70), where salt counts like any nutrient
 * (diabetes, lactose intolerance, weight loss, no needs), and is still "Not enough data" for
 * high blood pressure, whose rating turns on salt.
 */
const TABLE: [string, HealthNeeds, Row[]][] = [
  ["hypertension + seafood allergy", HYP_SEA, [
    ["noodles", "not_suitable", null, "noodlesC:85"],
    ["noodlesB", "caution", 62, "noodlesC:85"],
    ["noodlesC", "scored", 85, ""],
    ["malt", "scored", 70, "maltB:94"],
    ["maltB", "scored", 94, ""],
    ["maltC", "insufficient", null, "maltB:94"],
  ]],
  // Fix list 2026-11-28 P1-1: the 12 g malt drink is a sugary drink, Not suitable with diabetes
  // and weight loss (was Poor 45).
  ["diabetes", DIAB, [
    ["noodles", "scored", 54, "noodlesC:70,noodlesB:70"],
    ["malt", "not_suitable", null, ""],
    ["maltC", "scored", 70, ""],
  ]],
  ["lactose intolerance", LACT, [
    ["malt", "caution", 70, "maltB:92"],
    ["maltC", "scored", 70, "maltB:92"],
  ]],
  ["no needs (general)", NONE, [
    ["noodles", "scored", 37, "noodlesC:85,noodlesB:63"],
    ["malt", "scored", 70, "maltB:92"],
  ]],
  ["weight loss", WEIGHT, [
    ["noodles", "scored", 43, "noodlesC:76"],
    ["noodlesB", "scored", 45, "noodlesC:76"],
    ["malt", "not_suitable", null, "maltB:85"],
    ["maltC", "scored", 70, "maltB:85"],
  ]],
];

describe("golden scenarios from the prototype", () => {
  for (const [name, n, rows] of TABLE) {
    describe(name, () => {
      for (const [id, status, score, alts] of rows) {
        it(`${id} → ${status} ${score ?? "—"}${alts ? ` (alts ${alts})` : ""}`, () => {
          const a = assess(P(id), n);
          expect(a.status).toBe(status);
          expect(a.score).toBe(score);
          const got = alternatives(P(id), DEMO_PRODUCTS, n)
            .map((x) => `${x.product.id}:${x.assessment.score}`)
            .join(",");
          expect(got).toBe(alts);
        });
      }
    });
  }
});

describe("evidence wording", () => {
  it("names the allergen and the declared need", () => {
    const a = assess(P("noodles"), HYP_SEA);
    expect(a.evidence[0]).toEqual({ code: "allergen", text: "Your health profile says you have a crustacean allergy. This product contains crayfish, so it isn't suitable for you." });
    expect(a.hits).toEqual(["crayfish"]);
    expect(matchLabel(a)).toBe("Not suitable");
  });

  it("explains the may-contain caution", () => {
    const a = assess(P("noodlesB"), HYP_SEA);
    expect(a.evidence.map((e) => e.code)).toContain("trace");
    expect(matchLabel(a)).toBe("Caution");
  });

  it("says why a high-sugar drink is Not suitable with diabetes, without score-cap lines", () => {
    const a = assess(P("malt"), DIAB);
    expect(a.evidence.map((e) => e.code)).toEqual(["ingredient", "high", "note", "note", "note"]);
    expect(a.evidence[0]?.text).toMatch(/^Your health profile includes diabetes, so this sugary drink isn't suitable for you: 12 g of sugar per 100 ml/);
    expect(a.evidence.slice(2).map((e) => e.text)).toEqual([
      "Sugar is the third ingredient. Ingredients are listed by weight, largest first.",
      "A whole pack (330 ml) has about 39.6 g of sugars: 158% of your 25 g daily limit for free sugars. The label counts all sugars, including any from milk or fruit.",
      "Plain water is the best swap for sugary drinks: no sugar and no calories.",
    ]);
    expect(matchLabel(a)).toBe("Not suitable");
  });

  it("still explains the red cap for a high-sugar drink with no profile", () => {
    const a = assess(P("malt"), NONE);
    expect(a.capped).toBe(true);
    expect(a.evidence.map((e) => e.code)).toContain("capped");
    expect(matchLabel(a)).toBe("Moderate match");
  });

  it("lists every red nutrient even without personal weights (no false 'no conflicts')", () => {
    const a = assess(P("noodles"), NONE);
    expect(a.evidence.map((e) => e.text)).toEqual([
      "High fat: 18 g per 100 g.",
      "High saturated fat: 8 g per 100 g.",
      "High salt: 2.8 g per 100 g.",
    ]);
    expect(a.personal).toBe(false);
  });

  it("blocks the score when a key nutrient is missing", () => {
    const a = assess(P("maltC"), HYP_SEA);
    expect(a.evidence[0]).toEqual({ code: "missing_blocking", text: "No salt value on record, and this score depends on it." });
    expect(matchLabel(a)).toBe("Not enough data");
  });

  it("only says 'no conflicts' when nothing else applies", () => {
    const a = assess(P("noodlesC"), HYP_SEA);
    expect(a.evidence).toEqual([
      { code: "clear", text: "No conflicts found in the data checked. This is not a guarantee of safety." },
      // Positives come after "clear" and never replace it.
      { code: "positive", text: "The first ingredient is a wholegrain (wholewheat)." },
    ]);
  });
});

describe("general score", () => {
  it("is independent of personal needs", () => {
    expect(generalScore(P("noodles"))).toBe(37);
    // No salt value on record: rated on the rest, at most Fair (rules 2026.12.5; no rating in 2026.12.4).
    expect(generalScore(P("maltC"))).toBe(70);
  });
});

describe("alternatives eligibility (loophole H1)", () => {
  it("never recommends unverified products", () => {
    for (const p of DEMO_PRODUCTS) {
      for (const n of [HYP_SEA, DIAB, LACT, NONE, WEIGHT]) {
        for (const alt of alternatives(p, DEMO_PRODUCTS, n)) {
          expect(alt.product.verified).toBe(true);
          expect(alt.product.completeness).toBeGreaterThanOrEqual(5);
          expect(alt.assessment.status).toBe("scored");
          expect(alt.product.categoryId).toBe(p.categoryId);
        }
      }
    }
  });

  it("gives reasons in the user's priority order", () => {
    const [first] = alternatives(P("noodles"), DEMO_PRODUCTS, HYP_SEA);
    expect(first?.reasons).toEqual([
      "Passes your allergy and intolerance checks",
      "90% less salt per 100 g",
      "85% less saturated fat per 100 g",
    ]);
  });
});
