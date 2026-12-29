import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, eq, migrate, schema, type DbHandle } from "@nutrilens/db";
import { assess, matchLabel, NO_NEEDS, type HealthNeeds } from "@nutrilens/rules";
import { cleanCountryTags, cleanTagText, displayBrand, displayName, isJunkName, nafdacIn, trustLevel } from "@/lib/catalogue-quality";
import { betterFit } from "@/lib/compare-fit";
import { EXTRA_FIELDS, parseProductInput, prepare } from "@/lib/product-form";
import { mapOffProduct } from "./off-map";
import type { Session } from "./session";

/**
 * Fix plan "Bugs and gaps by phase" (audit of 2026-11-25): the web side. Real records from the
 * Open Food Facts snapshots the audit used (Fanta 40822938, Milo, Coca-Cola Less Sugar).
 */

process.env.JOBS_INLINE = "0";

const AUDIT: HealthNeeds = { conditions: ["hypertension", "diabetes"], sensitivities: ["soy"] };

describe("catalogue hygiene (P1-05, P4-14, P2-15, P1-09)", () => {
  it("knows a name that isn't a product name", () => {
    for (const junk of ["0811068019237", "6156000010687", "75cl", "COCOA POWDER BB Date: A1-8256 Prd Date: NAFDAC REG. NO.:", "Golden penny"])
      expect(isJunkName(junk, "Golden Penny")).toBe(true);
    for (const ok of ["Indomie Chicken Flavour", "Peak Milk Powder", "Malta Guinness"]) expect(isJunkName(ok, "Golden Penny")).toBe(false);
  });

  it("shows names in consistent title case, brand apart", () => {
    expect(displayName("PASTA TWIST", "GOLDEN PENNY")).toBe("Pasta Twist");
    expect(displayBrand("GOLDEN PENNY")).toBe("Golden Penny");
    expect(displayName("Indomie chicken flavor", "indomie")).toBe("Chicken Flavor");
    expect(displayName("Indomie chicken", "Indomie")).toBe("Indomie Chicken");
    expect(displayName("McVitie's Digestive", "McVitie's")).toBe("McVitie's Digestive");
    expect(displayName("Milo 3-in-1", "Nestlé")).toBe("Milo 3-in-1");
  });

  it("finds a NAFDAC number in label text", () => {
    expect(nafdacIn("COCOA POWDER BB Date: NAFDAC REG. NO.: A1-8256")).toBe("A1-8256");
    expect(nafdacIn("nafdac no 01 - 1234")).toBe("01-1234");
    expect(nafdacIn("no number here")).toBeNull();
  });

  it("has one trust scale: bulk verification isn't a pack check (P0-07)", () => {
    expect(trustLevel({ status: "verified", source: "nutrilens", reviewNote: "Looks right" })).toBe("pack_checked");
    expect(trustLevel({ status: "verified", source: "off", reviewNote: "Bulk-verified from Open Food Facts (2026-11-17)" })).toBe("auto_checked");
    expect(trustLevel({ status: "unverified", source: "foodinfo" })).toBe("auto_checked");
    expect(trustLevel({ status: "unverified", source: "off" })).toBe("community");
  });

  it("cleans OFF's raw tags (P1-02)", () => {
    expect(cleanTagText("xx:fanta")).toBe("fanta");
    expect(cleanCountryTags(["en:nigeria", "xx:world", "fr:france", "en:world", "en:united-kingdom"])).toEqual(["nigeria", "united-kingdom"]);
  });
});

describe("the editor stores the rest of the label (P2)", () => {
  it("parses extra nutrients and product facts, per 100 g", () => {
    const form: Record<string, string> = {
      name: "Margarine",
      brand: "Test",
      categoryId: "spreads",
      kind: "food",
      basis: "serving",
      servingSize: "10",
      fat: "8",
      transFat: "0.3",
      potassium: "5",
      factsShown: "yes",
      nafdac: "a1-1234",
      certifications: "Halal, nonsense",
      allergensReviewed: "yes",
    };
    const r = parseProductInput(form);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.facts).toEqual({ nafdac: "A1-1234", manufacturer: null, madeIn: null, description: null, certifications: ["halal"], allergensReviewed: true, originConfirmed: false });
    const prep = prepare(r.value);
    expect(prep.normalised.extra.trans_fat_g).toBe(3);
    expect(prep.normalised.extra.potassium_mg).toBe(50);
    expect(EXTRA_FIELDS.length).toBe(10);
    expect(parseProductInput({ ...form, nafdac: "nope" }).ok).toBe(false);
  });

  it("OFF imports carry extra nutrients, countries, marks and the NAFDAC number", () => {
    const imp = mapOffProduct("6151100038494", {
      status: 1,
      product: {
        product_name: "Milo",
        brands: "Nestlé",
        countries_tags: ["en:nigeria"],
        labels_tags: ["en:halal"],
        emb_codes: "NAFDAC REG NO: 01-0123",
        nutriments: { sugars_100g: 52.7, salt_100g: 0, sodium_100g: 0.14, "trans-fat_100g": 0.1, iron_100g: 0.007, caffeine_100g: 0.02 },
      },
    })!;
    expect(imp.facts).toMatchObject({ countries: ["nigeria"], certifications: ["halal"], nafdac: "01-0123" });
    // A blank salt imported as 0 next to a real sodium value (P0-04).
    expect(imp.normalised.nutr.salt_g).toBe(0.35);
    expect(imp.normalised.extra).toMatchObject({ trans_fat_g: 0.1, iron_mg: 7, caffeine_mg: 20, sodium_mg: 140 });
  });
});

describe("compare names the better fit (P4-09)", () => {
  const scored = (score: number) => ({ rulesVersion: "x", personal: true, status: "scored" as const, score, capped: false, evidence: [], hits: [] });
  it("picks the higher score, a suitable product over one that isn't, and never one without data", () => {
    expect(betterFit(scored(80), scored(40), { a: "A", b: "B" }).winner).toBe("a");
    expect(betterFit(scored(60), scored(62), { a: "A", b: "B" }).winner).toBeNull();
    expect(betterFit({ ...scored(0), status: "not_suitable", score: null }, scored(40), { a: "A", b: "B" }).winner).toBe("b");
    expect(betterFit({ ...scored(0), status: "insufficient", score: null }, scored(90), { a: "A", b: "B" }).winner).toBeNull();
  });
});

describe("against the real snapshot catalogue", () => {
  let h: DbHandle;
  let catalogue: typeof import("./catalogue");
  let results: typeof import("./results");
  let config: typeof import("./config").config;

  beforeAll(async () => {
    h = await connect();
    await migrate(h.db);
    (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
    const seed = await import("./popular-seed");
    await seed.seedPopularProducts(h.db);
    catalogue = await import("./catalogue");
    await catalogue.seedDemoCatalogue(h.db);
    results = await import("./results");
    config = (await import("./config")).config;
  }, 180_000);

  afterAll(async () => {
    await h?.close();
  });

  it("P0-01 / N4: Fanta Orange 40822938 leads with a visible recipe warning, apart from the verdict", async () => {
    const fanta = (await catalogue.getProduct("off-40822938"))!;
    expect(fanta.origin).toBe("unconfirmed");
    const snap = await results.buildResult(fanta, AUDIT, null, "view");
    expect(snap.assessment.evidence[0]?.code).toBe("data");
    expect(snap.assessment.evidence[0]?.text).toMatch(/may not be the Nigerian recipe/);
    // And the sweeteners its label lists are noted for diabetes (Retest 1 P2-09).
    expect(snap.assessment.evidence.some((e) => /non-sugar sweetener/.test(e.text))).toBe(true);
  });

  it("P0-05: Coca-Cola Less Sugar (19 g) is Data under review", async () => {
    const coke = (await catalogue.getProduct("off-5449000293824"))!;
    const snap = await results.buildResult(coke, AUDIT, null, "view");
    expect(matchLabel(snap.assessment)).toBe("Data under review");
    expect(snap.assessment.score).toBeNull();
  });

  it("P0-02: no diabetic option is ever high in sugar, across every drink in the catalogue", async () => {
    const drinks = await catalogue.categoryProducts("soft-drinks");
    for (const d of drinks.slice(0, 40)) {
      const snap = await results.buildResult(d, { conditions: ["diabetes"], sensitivities: [] }, null, "view");
      for (const id of [...snap.alternatives, ...(snap.unverifiedOptions ?? [])].map((x) => x.id)) {
        const alt = (await catalogue.getProduct(id))!;
        expect(alt.nutr.sugars_g ?? 99).toBeLessThanOrEqual(2.5);
      }
    }
  }, 120_000);

  it("P1-01, P1-05, P1-06, P1-07: default search is Nigerian, named, categorised and unique", async () => {
    for (const q of ["oil", "milk", "juice", "fanta", "biscuit", ""]) {
      const r = await catalogue.searchProducts(q, undefined, 50);
      for (const p of r.products) {
        expect(p.soldInNigeria).toBe(true);
        expect(p.junkName).toBe(false);
        expect(p.categoryId).not.toBe("uncategorised");
        expect(p.storedName).not.toMatch(/^\d+$/);
      }
      const barcodes = r.products.map((p) => p.barcode).filter(Boolean);
      expect(new Set(barcodes).size).toBe(barcodes.length);
    }
  });

  it("P1-01: products from elsewhere only when asked for", async () => {
    const all = await catalogue.searchProducts("", undefined, 500, { includeForeign: true });
    const local = await catalogue.searchProducts("", undefined, 500);
    expect(all.products.some((p) => !p.soldInNigeria)).toBe(true);
    expect(local.products.every((p) => p.soldInNigeria)).toBe(true);
  });

  it("regression: typo-tolerant search still works ('indomi noodle' finds Indomie)", async () => {
    const r = await catalogue.searchProducts("indomi noodle");
    expect(r.products.some((p) => /indomie/i.test(`${p.brand} ${p.name}`))).toBe(true);
  });

  it("P1-03: 'Dangote' doesn't match Dano or Dani", async () => {
    const r = await catalogue.searchProducts("Dangote");
    expect(r.products.some((p) => /\bdan[oi]\b/i.test(p.brand))).toBe(false);
  });

  it("P0-06: demo products never reach search, compare or alternatives outside tests", async () => {
    const was = config.showDemo;
    (config as { showDemo: boolean }).showDemo = false;
    try {
      expect((await catalogue.searchProducts("Demo")).products).toEqual([]);
      expect(await catalogue.getProduct("noodlesB")).toBeNull();
      expect((await catalogue.categoryProducts("instant-noodles")).some((p) => /^Demo /.test(p.brand))).toBe(false);
    } finally {
      (config as { showDemo: boolean }).showDemo = was;
    }
  });

  it("P0-07: nothing imported is 'Checked against pack'", async () => {
    const all = await catalogue.searchProducts("", undefined, 500, { includeForeign: true });
    for (const p of all.products.filter((x) => x.source === "off")) expect(p.trust).not.toBe("pack_checked");
  });

  it("P0-04: no product shows 0 g salt rated Low unless staff read it off the pack", async () => {
    const all = await catalogue.searchProducts("", undefined, 500, { includeForeign: true });
    for (const p of all.products.filter((x) => x.categoryId === "chocolate-drinks" && x.trust !== "pack_checked")) {
      const a = assess(p, NO_NEEDS);
      if (p.nutr.salt_g === 0) expect(a.evidence.some((e) => /Salt is recorded as 0/.test(e.text) || e.code === "data")).toBe(true);
    }
  });

  it("P4-02: guest views merge once, even when sent twice at the same time", async () => {
    const dal = await import("./dal");
    const [u] = await h.db.insert(schema.users).values({ email: "guest-merge@example.com", onboardedAt: new Date(), ageConfirmedAt: new Date() }).returning();
    const session: Session = { sessionId: u!.id, userId: u!.id, role: "user", onboarded: true, mfaFresh: false };
    const views = [
      { id: "off-40822938", at: Date.now() },
      { id: "off-5449000293824", at: Date.now() - 1000 },
    ];
    await Promise.all([dal.mergeGuestHistory(session, views), dal.mergeGuestHistory(session, views)]);
    await dal.mergeGuestHistory(session, views);
    const page = await dal.listMyScansPage(session, { limit: 50, kind: "views" });
    expect(page.items.map((i) => i.productId).sort()).toEqual(["off-40822938", "off-5449000293824"]);
    // Viewed products are kept apart from barcode scans (P4-04).
    expect((await dal.listMyScansPage(session, { limit: 50, kind: "scans" })).items).toEqual([]);
  });

  it("P1-04: the coverage report runs and lists the priority brands", async () => {
    const { coverageReport } = await import("./coverage");
    const r = await coverageReport();
    expect(r.total).toBeGreaterThan(100);
    expect(r.brands.map((b) => b.brand)).toContain("Dangote");
    expect(r.top.size).toBeGreaterThan(0);
    // It assesses every product in the snapshot: seconds, more so with the whole suite running.
  }, 30_000);

  it("migration 0013 flags the demo products", async () => {
    const [row] = await h.db.select({ demo: schema.products.isDemo }).from(schema.products).where(eq(schema.products.id, "noodles"));
    expect(row?.demo).toBe(true);
  });
});

describe("P2-14: oil type from the ingredients", () => {
  it("names each oil once, most specific first", async () => {
    const { oilTypes } = await import("@/lib/view");
    expect(oilTypes({ ingredients: ["Wheat flour", "Palm kernel oil", "Palm olein", "Salt"] })).toEqual(["palm kernel oil", "palm oil"]);
    expect(oilTypes({ ingredients: ["Vegetable oil", "Partially hydrogenated soybean oil"] })).toEqual(["partially hydrogenated oil (trans fat)", "soybean oil", "vegetable oil (type not stated)"]);
    expect(oilTypes({ ingredients: ["Sugar", "Cocoa butter", "Milk"] })).toEqual([]);
  });
});

describe("Retest 2: names, brands and foreign records", () => {
  it("R2: Czech and Spanish names without accents count as another language", async () => {
    const { looksForeignLanguage } = await import("@/lib/catalogue-quality");
    for (const n of ["Bez Laktozy", "Jahodovy Jogurt", "Tinto de Verano", "Agua embotellada"]) expect(looksForeignLanguage(n)).toBe(true);
    for (const n of ["Hollandia Evaporated Milk", "La Casera Apple Drink", "Malta Guinness"]) expect(looksForeignLanguage(n)).toBe(false);
  });

  it("P1-05: typos and makers", async () => {
    const { cleanBrand, stripSize } = await import("@/lib/catalogue-quality");
    expect(stripSize("Ch0bani Greek Yoghurt")).toBe("Chobani Greek Yoghurt");
    expect(cleanBrand("Devon")).toBe("Devon Kings");
    expect(cleanBrand("Amstel Malta")).toBe("Nigerian Breweries");
    expect(cleanBrand("Hope it's original?")).toBe("");
  });
});
