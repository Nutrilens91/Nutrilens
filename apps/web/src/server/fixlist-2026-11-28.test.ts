import { describe, expect, it } from "vitest";
import { brandFromName, cleanIngredientText, cleanMayContain, decodeEntities, looksLikeAnalysis, trustLevel } from "@/lib/catalogue-quality";
import { completenessView } from "@/lib/completeness";
import { searchTerms, squash } from "@/lib/search-terms";

/** Fix list for developers, 28 Nov 2026: the app side. Pure functions only. */

describe("P0-5: bulk-verified records are auto-checked, never 'Checked against pack'", () => {
  it("whatever the product status, before or after migration 0020", () => {
    const old = "Bulk-verified from Open Food Facts (2026-11-19) by scripts/ops/refresh-verify-off.ts on the dev catalogue. No pack check, no second reviewer.";
    const now = "Auto-checked in bulk from Open Food Facts (2026-11-28) by scripts/ops/refresh-verify-off.ts on the dev catalogue.";
    expect(trustLevel({ status: "verified", source: "off", reviewNote: old })).toBe("auto_checked");
    expect(trustLevel({ status: "unverified", source: "off", reviewNote: old })).toBe("auto_checked");
    expect(trustLevel({ status: "unverified", source: "off", reviewNote: now })).toBe("auto_checked");
    expect(trustLevel({ status: "verified", source: "off", reviewNote: "Checked against the pack bought in Lagos." })).toBe("pack_checked");
    expect(trustLevel({ status: "unverified", source: "off", reviewNote: null })).toBe("community");
  });
});

describe("P1-6 and P2-2: bad source text is cleaned", () => {
  it("decodes HTML entities left in imported text", () => {
    expect(decodeEntities("Magnesium &lt;0.6, Fish &amp; chips &quot;x&quot; it&#39;s")).toBe("Magnesium <0.6, Fish & chips \"x\" it's");
    expect(decodeEntities("plain")).toBe("plain");
  });
  it("drops Pure Life's mineral analysis and Aquarina's nutrition panel from the ingredients", () => {
    expect(looksLikeAnalysis("Magnesium <0.6, Sodium <8.6, Sulphate <6.0, Calcium 32, Bicarbonate <22, Chloride 57.2")).toBe(true);
    expect(cleanIngredientText("Magnesium &lt;0.6, Sodium &lt;8.6, Sulphate &lt;6.0, Calcium 32, Bicarbonate &lt;22, Chloride 57.2")).toBe("");
    expect(cleanIngredientText("Nutrition Facts Serving Size: 1L (33.8 fl oz) Servings per container: 1 Amount per serving: - Calories: 0")).toBe("");
    expect(looksLikeAnalysis("Calcium 12 mg/l, Magnesium 4 mg/l, Sodium 8 mg/l, pH 7.2")).toBe(true);
  });
  it("keeps real ingredient lists, percentages and all", () => {
    const lucozade = "Carbonated Water, Glucose Syrup (11%), Orange Juice from Concentrate (6%), Acid (Citric Acid), Caffeine";
    expect(looksLikeAnalysis(lucozade)).toBe(false);
    expect(cleanIngredientText(lucozade)).toBe(lucozade);
    expect(looksLikeAnalysis("Wheat flour, Palm oil, Salt, Sugar, Calcium carbonate, Iron, Vitamin B1 (0.5 mg)")).toBe(false);
  });
  it("a 'may contain' that names nothing is dropped, entities or not", () => {
    expect(cleanMayContain("May contain made in a factory")).toBe("");
    expect(cleanMayContain("May contain nuts &amp; sesame")).toBe("May contain nuts & sesame");
  });
});

describe("Brand mapping: Bigi Cola and Aquarina aren't Coca-Cola", () => {
  it("the name decides", () => {
    expect(brandFromName("Bigi cola")).toBe("Bigi");
    expect(brandFromName("AQUARINA TABLE WATER")).toBe("Aquarina");
    expect(brandFromName("Coca-Cola Original Taste")).toBeNull();
  });
});

describe("Search: spaces, hyphens and other names", () => {
  it("'coca cola', 'coca-cola' and 'cocacola' are one search", () => {
    expect(squash("coca cola")).toBe("cocacola");
    expect(squash("Coca-Cola")).toBe("cocacola");
  });
  it("'groundnut' also searches 'peanut', inside a longer search too", () => {
    expect(searchTerms("groundnut")).toEqual(["groundnut", "peanut"]);
    expect(searchTerms("nutzy groundnut paste")).toContain("nutzy peanut paste");
    expect(searchTerms("milo")).toEqual(["milo"]);
  });
});

describe("P1-5: data completeness is worked out per product", () => {
  const empty = { energy_kcal: null, fat_g: null, saturates_g: null, sugars_g: null, salt_g: null };
  it("Aquarina, with no ingredients and no panel, says so", () => {
    const c = completenessView({ name: "Aquarina Table Water", brand: "Aquarina", packSize: 1500, ingredients: [], nutr: empty, categoryId: "water" });
    expect(c).toEqual({ have: 4, total: 6, missing: ["ingredients", "full nutrition panel"] });
  });
  it("a complete record lists nothing missing", () => {
    const c = completenessView({ name: "Milo", brand: "Nestlé", packSize: 400, ingredients: ["Sugar"], nutr: { energy_kcal: 1, fat_g: 1, saturates_g: 1, sugars_g: 1, salt_g: 1 }, categoryId: "chocolate-drinks" });
    expect(c.missing).toEqual([]);
    expect(c.have).toBe(6);
  });
});
