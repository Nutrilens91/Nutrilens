import { describe, expect, it } from "vitest";
import type { Evidence } from "@nutrilens/rules";
import { verdictReasons } from "./verdict-reasons";

const e = (code: Evidence["code"], text: string = code) => ({ code, text }) as Evidence;

describe("the reasons in the verdict card", () => {
  it("never hides a safety reason, even past the limit of three", () => {
    const safety = [e("trace", "t1"), e("allergen", "a1"), e("possible", "p1"), e("intolerance", "i1"), e("missing_blocking", "m1")];
    const { shown, hidden } = verdictReasons([e("high"), ...safety]);
    for (const x of safety) expect(shown).toContain(x);
    expect(shown[0]!.code).toBe("allergen");
    expect(hidden.map((x) => x.code)).toEqual(["high"]);
  });

  it("fills up to three with what else counts against it, ingredients first, and keeps the rest", () => {
    const { shown, hidden } = verdictReasons([e("high", "h1"), e("high", "h2"), e("high", "h3"), e("ingredient"), e("positive")]);
    expect(shown.map((x) => x.text)).toEqual(["ingredient", "h1", "h2"]);
    expect(hidden.map((x) => x.text)).toEqual(["h3", "positive"]);
  });

  it("puts what matters for the person's own condition before general notes", () => {
    const { shown } = verdictReasons([e("allergen"), e("high", "High fat"), e("high", "High saturated fat"), e("high", "High salt. Your health profile includes high blood pressure.")]);
    expect(shown.map((x) => x.text)).toEqual(["allergen", "High salt. Your health profile includes high blood pressure.", "High fat"]);
  });

  it("says what is in its favour only when nothing counts against it, and leaves record notes out", () => {
    const { shown, hidden } = verdictReasons([e("positive"), e("clear"), e("data")]);
    expect(shown.map((x) => x.code)).toEqual(["positive", "clear"]);
    expect(hidden).toEqual([]);
  });
});
