import { describe, expect, it } from "vitest";
import { columnMismatches, columnsDisagree } from "../src";

/** A fruit and fibre cereal: 23 g sugar per 100 g is 9.3 g in the 40 g serving the pack also prints. */
const PER_100 = { energyKcal: 380, fat: 6, saturates: 3.3, sugars: 23, salt: 0.75, carbs: 69, protein: 8, fibre: 9 };
const PER_40G = { energyKcal: 152, fat: 2.4, saturates: 1.3, sugars: 9.3, salt: 0.3, carbs: 28, protein: 3.2, fibre: 3.6 };

describe("the two columns of a label", () => {
  it("agree when per serving is per 100 × serving size, within the label's rounding", () => {
    const c = columnMismatches(PER_100, PER_40G, 40);
    expect(c.compared).toHaveLength(8);
    expect(c.mismatched).toEqual([]);
    expect(columnsDisagree(c)).toBe(false);
  });

  it("name the one value that was misread", () => {
    const c = columnMismatches({ ...PER_100, sugars: 2.3 }, PER_40G, 40);
    expect(c.mismatched).toEqual(["sugars"]);
    expect(columnsDisagree(c)).toBe(false);
  });

  it("disagree as a whole when the serving column was read as per 100 g", () => {
    const c = columnMismatches(PER_40G, PER_40G, 40);
    expect(c.mismatched.length).toBeGreaterThan(4);
    expect(columnsDisagree(c)).toBe(true);
  });

  it("disagree as a whole when the serving size is wrong", () => {
    expect(columnsDisagree(columnMismatches(PER_100, PER_40G, 30))).toBe(true);
  });

  it("compare nothing without a serving size or a second column", () => {
    expect(columnMismatches(PER_100, PER_40G, null).compared).toEqual([]);
    expect(columnMismatches(PER_100, {}, 40).compared).toEqual([]);
    expect(columnMismatches(PER_100, { sugars: null }, 40).compared).toEqual([]);
  });

  it("leave small values alone: 0.5 g fat per 100 g printed as 0.2 g in 30 g", () => {
    expect(columnMismatches({ fat: 0.5, salt: 1.13 }, { fat: 0.2, salt: 0.3 }, 30).mismatched).toEqual([]);
  });
});
