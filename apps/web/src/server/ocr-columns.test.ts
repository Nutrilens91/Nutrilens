import { describe, expect, it } from "vitest";
import { crossCheckColumns, LOW_CONFIDENCE, type OcrResult } from "./ocr";

const sure = (value: string) => ({ value, confidence: 0.95 });

/** A fruit and fibre cereal read from the per 100 g column, with a 40 g serving. */
const READ: OcrResult = {
  basis: sure("100g"), servingSize: sure("40"), energyKcal: sure("380"), fat: sure("6"), saturates: sure("3.3"),
  sugars: sure("23"), salt: sure("0.75"), carbs: sure("69"), protein: sure("8"), fibre: sure("9"),
};
const SERVING = { energyKcal: "152", fat: "2.4", saturates: "1.3", sugars: "9.3", salt: "0.3", carbs: "28", protein: "3.2", fibre: "3.6" };

const low = (r: OcrResult) => Object.entries(r).filter(([, v]) => v!.confidence < LOW_CONFIDENCE).map(([k]) => k).sort();

describe("label photo: the per-100 column checked against the per-serving column", () => {
  it("leaves a label alone when its columns agree", () => {
    expect(crossCheckColumns(READ, SERVING)).toEqual(READ);
  });

  it("marks one value the other column contradicts (sugar read from the serving column)", () => {
    const out = crossCheckColumns({ ...READ, sugars: sure("9.3") }, SERVING);
    expect(low(out)).toEqual(["sugars"]);
    expect(out.sugars!.value).toBe("9.3");
  });

  it("marks the column and serving size too when the whole serving column was read as per 100 g", () => {
    const wrong: OcrResult = { ...READ, ...Object.fromEntries(Object.entries(SERVING).map(([k, v]) => [k, sure(v)])) };
    const out = crossCheckColumns(wrong, SERVING);
    expect(low(out)).toEqual(expect.arrayContaining(["basis", "servingSize", "sugars", "energyKcal"]));
  });

  it("checks nothing for a per-serving label or a label with one column", () => {
    const perServing = { ...READ, basis: sure("serving") };
    expect(crossCheckColumns(perServing, SERVING)).toEqual(perServing);
    expect(crossCheckColumns(READ, { sugars: null })).toEqual(READ);
    const noSize: OcrResult = { ...READ };
    delete noSize.servingSize;
    expect(crossCheckColumns(noSize, SERVING)).toEqual(noSize);
  });
});
