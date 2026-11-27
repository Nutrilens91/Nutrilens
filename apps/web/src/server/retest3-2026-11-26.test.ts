import { describe, expect, it } from "vitest";
import { cleanBrand, cleanMayContain, inferBrand } from "@/lib/catalogue-quality";
import { parseLogForm } from "./log";

/** Retest 3 (2026-11-26), app side: N8, P1-05, S5. Pure functions only. */
const clientId = "2f1c6c1e-6a52-4f39-9d34-5b6f6f8e7a10";
const scanId = "0b3a7f0e-1d4c-4c7e-8b65-2a9d0f6e5c11";

describe("N8: a factory note that names nothing is dropped", () => {
  it("drops Coca-Cola's 'May contain made in a factory'", () => {
    expect(cleanMayContain("May contain made in a factory")).toBe("");
    expect(cleanMayContain("Made in a factory.")).toBe("");
  });
  it("keeps a factory note that names allergens", () => {
    expect(cleanMayContain("May contain made in a factory that also handles peanuts")).toBe("Made in a factory that also handles peanuts");
  });
});

describe("P1-05: Golden Morn has one brand", () => {
  for (const b of ["Nestle Nutrition", "Nestle Nigeria Plc", "Golden Morn", "Nestle"])
    it(`${b} → Nestlé`, () => expect(cleanBrand(b)).toBe("Nestlé"));
  it("a brand worked out from the name goes through the same fixes", () => {
    expect(cleanBrand(inferBrand("Golden Morn Maize"))).toBe("Nestlé");
  });
});

describe("S5: the plain form counts small portions", () => {
  it("3 portions of 10 g are 30 g", () => {
    expect(parseLogForm({ clientId, scanId, packs: "3", portion: "10" })?.amount).toEqual({ grams: 30 });
  });
  it("without a portion, packs stay packs", () => {
    expect(parseLogForm({ clientId, scanId, packs: "1.5" })?.amount).toEqual({ packs: 1.5 });
  });
  it("a silly portion is refused", () => {
    expect(parseLogForm({ clientId, scanId, packs: "1", portion: "5000" })).toBeNull();
  });
});
