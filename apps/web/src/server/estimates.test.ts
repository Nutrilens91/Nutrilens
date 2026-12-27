import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connect, migrate, schema, type DbHandle } from "@nutrilens/db";
import { assess, DEFAULT_RULES, type HealthNeeds } from "@nutrilens/rules";
import type { CatalogueProduct } from "@/lib/catalogue-types";
import { estimateRating, INDIRECT_MAX, webWarnings, type Research, type Typical } from "@/lib/estimate";

/**
 * Every product gets a rating (2026-12-27): estimates for thin records, from a web search and what
 * is usual for the kind of food. The point of most of these: an estimate never passes an allergy check.
 */

process.env.JOBS_INLINE = "0";
process.env.PRODUCT_RESEARCH = "fixture";

let h: DbHandle;
let pr: typeof import("./product-research");
let es: typeof import("./estimates");

beforeAll(async () => {
  h = await connect();
  await migrate(h.db);
  (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
  pr = await import("./product-research");
  es = await import("./estimates");
}, 60_000);
afterAll(async () => h?.close());
beforeEach(() => pr.clearResearchMemory());

const NONE: HealthNeeds = { conditions: [], sensitivities: [], customAvoid: [] };
const PEANUT: HealthNeeds = { ...NONE, sensitivities: ["peanut"] };
const BLANK = { energy_kcal: null, fat_g: null, saturates_g: null, sugars_g: null, salt_g: null };
const HEALTHY = { energy_kcal: 375, fat_g: 2, saturates_g: 0.4, sugars_g: 3, salt_g: 0.2 };

const product = (o: Partial<CatalogueProduct> = {}): CatalogueProduct => ({
  id: "x", name: "Crunchy Snack", brand: "Test", categoryId: "biscuits", categoryName: "Biscuits", kind: "food", packSize: 100, verified: false, completeness: 3,
  ingredients: [], mayContain: "", nutr: { ...BLANK }, carbs_g: null, protein_g: null, fibre_g: null, barcode: null, status: "unverified", source: "off",
  versionId: "00000000-0000-4000-8000-000000000001", versionNo: 1, notes: [], sourceRef: null, ...o,
});
const research = (o: Partial<Research> = {}): Research => ({
  found: true, basis: "product", name: "Crunchy Snack", brand: "Test", kind: "food", ingredientsText: "Maize, water", contains: "", mayContain: "", nutr: { ...HEALTHY },
  about: "", notice: null, sources: [{ url: "https://a.example/", title: "A" }], model: "t", at: new Date().toISOString(), ...o,
});
const typical: Typical = { categoryId: "biscuits", categoryName: "Biscuits", kind: "food", nutr: { ...HEALTHY }, count: 9 };
const rate = (p: CatalogueProduct, needs: HealthNeeds, r: Research | null, t: Typical | null) => estimateRating(p, assess(p, needs, DEFAULT_RULES), needs, DEFAULT_RULES, r, t);

describe("the allergy rule", () => {
  it("never passes a product without an ingredient list, however good the web makes it look", () => {
    for (const basis of ["product", "similar", "knowledge"] as const) {
      const e = rate(product(), PEANUT, research({ basis }), typical);
      expect(e.label).toBe("Check the pack first");
      expect(e.tone).not.toBe("good");
      expect(e.score).toBeNull();
      expect(e.reasons.join(" ")).toMatch(/On nutrition alone/);
    }
    expect(rate(product(), PEANUT, null, typical).label).toBe("Check the pack first");
    expect(rate(product(), PEANUT, null, null).label).toBe("Check the pack first");
    expect(rate(product({ nutr: { ...HEALTHY } }), { ...NONE, customAvoid: ["palm oil"] }, research(), null).label).toBe("Check the pack first");
    expect(rate(product(), { ...NONE, conditions: ["halal"] }, research(), typical).label).toBe("Check the pack first");
  });

  it("turns stricter when the web names the allergen, and says where that came from", () => {
    const e = rate(product(), PEANUT, research({ contains: "peanut" }), null);
    expect(e.label).toBe("Likely not suitable");
    expect(e.reasons.join(" ")).toMatch(/Information found online says this product contains/);
    expect(e.reasons.join(" ")).not.toMatch(/\bThis product contains/);
    expect(rate(product(), PEANUT, research({ basis: "similar", ingredientsText: "Wheat, groundnuts" }), null).reasons.join(" ")).toMatch(/Products like this usually contain/);
  });

  it("warns on a rated product when pages about it name an allergen the record lacks", () => {
    const p = product({ ingredients: ["Maize", "Salt"], nutr: { ...HEALTHY } });
    const base = assess(p, PEANUT, DEFAULT_RULES);
    expect(base.status).toBe("scored");
    expect(webWarnings(p, base, PEANUT, DEFAULT_RULES, research({ contains: "peanut" }))).toHaveLength(1);
    expect(webWarnings(p, base, PEANUT, DEFAULT_RULES, research({ contains: "milk" }))).toEqual([]);
    expect(webWarnings(p, base, PEANUT, DEFAULT_RULES, research({ basis: "similar", contains: "peanut" }))).toEqual([]);
    // Already said by the record: not said twice.
    const known = product({ ingredients: ["Peanuts"], nutr: { ...HEALTHY } });
    expect(webWarnings(known, assess(known, PEANUT, DEFAULT_RULES), PEANUT, DEFAULT_RULES, research({ ingredientsText: "Groundnut paste", contains: "peanut" }))).toEqual([]);
  });
});

describe("a rating for every product", () => {
  it("uses the product's own figures from the web in full, and holds back anything less direct", () => {
    expect(rate(product(), NONE, research(), null)).toMatchObject({ label: "Good", from: "product" });
    for (const e of [rate(product(), NONE, research({ basis: "similar" }), null), rate(product(), NONE, null, typical)]) {
      expect(e.score).toBeLessThanOrEqual(INDIRECT_MAX);
      expect(e.label).toBe("Fair");
    }
  });

  it("still answers when nothing at all is known", () => {
    expect(rate(product(), NONE, null, null)).toMatchObject({ label: "Caution", score: null, from: "name" });
    expect(rate(product(), { ...NONE, conditions: ["diabetes"] }, research({ found: false }), null).label).toBe("Caution");
  });

  it("sets aside values that can't be right instead of using them", () => {
    const p = product({ nutr: { ...HEALTHY, sugars_g: 80 }, carbs_g: 10, dataIssues: ["Sugar is above carbohydrate."] });
    expect(assess(p, NONE, DEFAULT_RULES).underReview).toBe(true);
    expect(rate(p, NONE, null, typical)).toMatchObject({ label: "Fair", from: "typical" });
  });
});

describe("what a search may claim", () => {
  const raw = {
    found: true, basis: "product" as const, name: "A", brand: null, kind: "food" as const, ingredients: "Not stated", contains: "none", mayContain: "", energyKcal: 5000, fat: 5, saturates: 9, sugars: -1, salt: 1,
    about: "This is safe for everyone.", notice: "Recalled.", noticeUrl: "https://made-up.example/", sources: ["https://made-up.example/", "javascript:alert(1)"],
  };
  it("needs real pages, sane figures, and never calls a product safe", () => {
    const r = pr.checkedResearch(raw, [{ url: "javascript:alert(1)", title: "x" }], "m");
    expect(r).toMatchObject({ basis: "knowledge", sources: [], notice: null, about: "", ingredientsText: "", contains: "" });
    expect(r.nutr).toEqual({ energy_kcal: null, fat_g: 5, saturates_g: null, sugars_g: null, salt_g: 1 });
  });
  it("keeps a recall with the page it is on", () => {
    const r = pr.checkedResearch({ ...raw, noticeUrl: "https://nafdac.example/1", sources: ["https://nafdac.example/1"] }, [{ url: "https://nafdac.example/1", title: "Notice" }], "m");
    expect(r.notice).toEqual({ text: "Recalled.", url: "https://nafdac.example/1" });
    expect(r.basis).toBe("product");
  });
});

describe("searching once for everyone", () => {
  it("is kept in the database without the typed name, and used for lists", async () => {
    const r = await pr.researchProduct("00000000-0000-4000-8000-00000000000a", { name: "Aunty's secret snack" });
    expect(r?.sources).toEqual([{ url: "https://example.com/product", title: "Example shop listing" }]);
    const rows = await h.db.select().from(schema.productResearch);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.key).not.toMatch(/secret/i);
    pr.clearResearchMemory();
    expect((await pr.knownResearch([rows[0]!.key])).size).toBe(1);

    const p = product();
    expect((await es.estimatesFor([p], NONE, DEFAULT_RULES)).has("x")).toBe(true);
    // A list never starts a search.
    expect(await h.db.select().from(schema.productResearch)).toHaveLength(1);
  });
});
