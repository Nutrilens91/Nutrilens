import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { assess, joinPrecautions, parseIngredients } from "@nutrilens/rules";
import { connect, eq, inArray, migrate, schema, type DbHandle } from "@nutrilens/db";
import { decryptFoodinfo, encryptFoodinfo } from "./foodinfo-crypto";
import { foodinfoBarcodes, foodinfoListedBarcodes, mapFoodinfoProduct, parseQuantity } from "./foodinfo-map";
import { foodinfoBudget, foodinfoSettings, importFoodinfoBarcode, listFoodinfoBarcodes, unwrapFoodinfo } from "./foodinfo";
import { syncFoodinfoPage } from "./foodinfo-sync";
import { storeExternalProduct } from "./external-import";

/** Shaped like https://hellofoodinfo.com/docs/response-schema (product + nutrition + labelling + scores + nafdacDetails). */
const FIXTURE = {
  _id: "abc",
  barcode: "6151100031013",
  productName: "Fixture Chicken Noodles",
  brand: "Fixture Foods",
  quantity: "70g",
  category: "Grains & Pasta",
  subcategory: "Instant Noodles",
  manufacturer: "Fixture Foods Nigeria Ltd",
  distributor: "N/A",
  barcodeVerified: "Yes",
  statesFound: ["Lagos", "Abuja", "Kano"],
  countryOfOrigin: "Nigeria",
  packagingType: "Sachet",
  verificationSource: "NAFDAC",
  isActive: true,
  nutrition: [
    { nutrient: "Energy", value: 1925, unit: "kJ", perBasis: "Per 100g" },
    { nutrient: "Energy", value: 460, unit: "kcal", perBasis: "Per 100g" },
    { nutrient: "Total Fat", value: 18, unit: "g", perBasis: "Per 100g" },
    { nutrient: "Saturated Fat", value: 8, unit: "g", perBasis: "Per 100g" },
    { nutrient: "Trans Fat", value: 0.1, unit: "g", perBasis: "Per 100g" },
    { nutrient: "Carbohydrate", value: 62, unit: "g", perBasis: "Per 100g" },
    { nutrient: "Sugars", value: 3, unit: "g", perBasis: "Per 100g" },
    { nutrient: "Dietary Fibre", value: 2.5, unit: "g", perBasis: "Per 100g" },
    { nutrient: "Protein", value: 9, unit: "g", perBasis: "Per 100g" },
    { nutrient: "Sodium", value: 1100, unit: "mg", perBasis: "Per 100g" },
    { nutrient: "Vitamin C", value: 2, unit: "mg", perBasis: "Per 100g" },
    { nutrient: "Energy", value: 322, unit: "kcal", perBasis: "Per serving", servingSize: "70g" },
  ],
  labelling: {
    nafdacNumber: "01-0673",
    glutenFree: "declared_false",
    allergensDeclared: "Wheat, Soya",
    additivesDeclared: "E621",
    ingredientsText: "Wheat flour, palm oil, salt, seasoning (monosodium glutamate, crayfish powder, spices)",
    ingredients: ["Wheat flour", "palm oil", "salt"],
  },
  scores: { degreeOfProcessing: "Ultra-processed", nutritionScore: "D" },
  nafdacDetails: { nafdacNumber: "01-0673", productName: "FIXTURE CHICKEN NOODLES", expiryDate: "01/03/2025", country: "Nigeria" },
};

describe("Foodinfo envelope (AES-256-GCM, PBKDF2 root + HKDF-SHA512)", () => {
  it("round-trips and rejects a wrong key, a changed byte or another version", () => {
    const env = encryptFoodinfo({ hello: "Lagos" }, "enc-key");
    expect(decryptFoodinfo(env, "enc-key")).toEqual({ hello: "Lagos" });
    expect(() => decryptFoodinfo(env, "other-key")).toThrow();
    const buf = Buffer.from(env, "base64");
    buf[buf.length - 1] = buf[buf.length - 1]! ^ 1;
    expect(() => decryptFoodinfo(buf.toString("base64"), "enc-key")).toThrow();
    const v1 = Buffer.from(env, "base64");
    v1[0] = 1;
    expect(() => decryptFoodinfo(v1.toString("base64"), "enc-key")).toThrow(/version/);
  });

  // Mirrors the WebCrypto routine in Foodinfo's own dashboard (read 2026-11-30): PBKDF2 root key
  // over a fixed salt, then HKDF-SHA512 per message. Written independently of foodinfo-crypto.ts
  // so a wrong derivation there fails here, which a round-trip alone cannot catch.
  it("decrypts an envelope built the way Foodinfo builds it", async () => {
    const subtle = globalThis.crypto.subtle;
    const te = new TextEncoder();
    const encKey = "test-encryption-key";
    const rootSalt = await subtle.digest("SHA-256", te.encode("foodinfo-root-key-salt-v2"));
    const pw = await subtle.importKey("raw", te.encode(encKey), "PBKDF2", false, ["deriveBits"]);
    const rootBits = await subtle.deriveBits({ name: "PBKDF2", salt: rootSalt, iterations: 100_000, hash: "SHA-512" }, pw, 256);
    const root = await subtle.importKey("raw", rootBits, "HKDF", false, ["deriveKey"]);
    const salt = globalThis.crypto.getRandomValues(new Uint8Array(32));
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const key = await subtle.deriveKey(
      { name: "HKDF", hash: "SHA-512", salt, info: te.encode("foodinfo-v2-message-key") },
      root,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt"],
    );
    const sealed = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv }, key, te.encode(JSON.stringify({ success: true, data: { name: "Indomie" } }))));
    const ct = sealed.subarray(0, sealed.length - 16);
    const tag = sealed.subarray(sealed.length - 16);
    const env = Buffer.concat([Buffer.from([2]), salt, iv, tag, ct]).toString("base64");
    expect(decryptFoodinfo(env, encKey)).toEqual({ success: true, data: { name: "Indomie" } });
  });
});

describe("Foodinfo mapping", () => {
  const m = mapFoodinfoProduct(FIXTURE, new Date("2026-11-19"))!;

  it("maps per-100 g nutrition, converting sodium mg to salt and ignoring trans fat and vitamins", () => {
    expect(m.basis).toBe("100g");
    expect(m.normalised.nutr).toEqual({ energy_kcal: 460, fat_g: 18, saturates_g: 8, sugars_g: 3, salt_g: 2.75 });
    expect(m.normalised.carbs_g).toBe(62);
    expect(m.normalised.protein_g).toBe(9);
    expect(m.normalised.fibre_g).toBe(2.5);
  });

  it("keeps ingredients, the declared allergens, category, pack size and kind", () => {
    expect(m.ingredientsText).toBe("Wheat flour, palm oil, salt, seasoning (monosodium glutamate, crayfish powder, spices). Allergy advice: contains Wheat, Soya");
    expect(m.categoryId).toBe("instant-noodles");
    expect(m.packSize).toBe(70);
    expect(m.kind).toBe("food");
  });

  it("records NAFDAC number, an expired registration, NOVA grade and where it's sold", () => {
    expect(m.nafdacNumber).toBe("01-0673");
    expect(m.normalised.notes).toEqual(
      expect.arrayContaining([
        "From Foodinfo (hellofoodinfo.com); not yet checked by NutriLens.",
        "NAFDAC registration number on the label: 01-0673.",
        "The NAFDAC registry shows this registration expired on 01/03/2025. Check the pack and the NAFDAC Greenbook.",
        "Foodinfo's processing grade (NOVA): Ultra-processed.",
        "Seen in shops in Lagos, Abuja, Kano.",
      ]),
    );
  });

  it("feeds the assessment: the crustacean allergen in the seasoning is found", () => {
    const a = assess(
      {
        id: "x", name: m.name, brand: m.brand, categoryId: m.categoryId, categoryName: "", kind: m.kind, packSize: m.packSize ?? 0,
        verified: false, completeness: 6, ingredients: [m.ingredientsText], mayContain: "", nutr: m.normalised.nutr,
      },
      { conditions: [], sensitivities: ["crustaceans", "soy"] },
    );
    expect(a.status).toBe("not_suitable");
  });

  it("keeps a precautionary statement as 'may contain', not as an ingredient (audit M8)", () => {
    const f = mapFoodinfoProduct(
      { ...FIXTURE, labelling: { ...FIXTURE.labelling, allergensDeclared: "Wheat, Soya. May contain milk and sesame" } },
      new Date("2026-11-19"),
    )!;
    expect(f.mayContain).toBe("May contain milk and sesame");
    expect(m.mayContain).toBe("");
    const parsed = parseIngredients(f.ingredientsText);
    const base = {
      id: "x", name: f.name, brand: f.brand, categoryId: f.categoryId, categoryName: "", kind: f.kind, packSize: 70, verified: false,
      completeness: 6, ingredients: parsed.items.map((i) => i.text), allergyAdvice: parsed.advice, mayContain: joinPrecautions(f.mayContain, parsed.mayContain),
      nutr: f.normalised.nutr,
    };
    // A trace is Caution; before, the whole statement read as "contains milk" (Not suitable).
    expect(assess(base, { conditions: [], sensitivities: ["milk"] }).status).toBe("caution");
    expect(assess(base, { conditions: [], sensitivities: ["soy"] }).status).toBe("not_suitable");
  });

  it("falls back to per-serving values with the serving size, and drinks by volume", () => {
    const d = mapFoodinfoProduct({
      ...FIXTURE, quantity: "50cl", subcategory: "Soft Drinks",
      nutrition: [{ nutrient: "Sugars", value: 26.5, unit: "g", perBasis: "Per serving", servingSize: "250ml" }],
    })!;
    expect(d.kind).toBe("drink");
    expect(d.packSize).toBe(500);
    expect(d.categoryId).toBe("soft-drinks");
    expect(d.normalised.nutr.sugars_g).toBe(10.6);
  });

  it("keeps the pack's serving size next to per-100 values, unless the source's own columns disagree", () => {
    // 460 kcal per 100 g is 322 kcal in the 70 g serving the fixture gives.
    const p = mapFoodinfoProduct(FIXTURE)!;
    expect(p.basis).toBe("100g");
    expect(p.servingSize).toBe(70);
    expect(p.normalised.nutr.sugars_g).toBe(3);
    const per100 = FIXTURE.nutrition.filter((r) => r.perBasis === "Per 100g");
    // "Per 40g" as the basis, with no servingSize field.
    expect(mapFoodinfoProduct({ ...FIXTURE, nutrition: [...per100, { nutrient: "Energy", value: 184, unit: "kcal", perBasis: "Per 40g" }] })!.servingSize).toBe(40);
    // 322 kcal can't be a 30 g serving of a food with 460 kcal per 100 g.
    expect(mapFoodinfoProduct({ ...FIXTURE, nutrition: [...per100, { nutrient: "Energy", value: 322, unit: "kcal", perBasis: "Per serving", servingSize: "30g" }] })!.servingSize).toBeNull();
    // A "serving" of 100 g on the per-100 rows says nothing.
    expect(mapFoodinfoProduct({ ...FIXTURE, nutrition: per100.map((r) => ({ ...r, servingSize: "100g" })) })!.servingSize).toBeNull();
    expect(mapFoodinfoProduct({ ...FIXTURE, nutrition: per100 })!.servingSize).toBeNull();
  });

  it("notes Foodinfo's A-E nutrition grade and its barcode check", () => {
    const m = mapFoodinfoProduct({ ...FIXTURE, scores: { degreeOfProcessing: "Ultra-processed", nutritionScore: "d" } })!;
    expect(m.normalised.notes).toContain("Foodinfo's nutrition grade: D (A best, E worst).");
    expect(m.normalised.notes).toContain("Foodinfo checked the barcode against NAFDAC.");
    const none = mapFoodinfoProduct({ ...FIXTURE, barcodeVerified: "No", scores: { nutritionScore: "N/A" } })!;
    expect(none.normalised.notes.join(" ")).not.toMatch(/nutrition grade|checked the barcode/);
  });

  it("refuses delisted products, bad barcodes and nameless records", () => {
    expect(mapFoodinfoProduct({ ...FIXTURE, isActive: false })).toBeNull();
    expect(mapFoodinfoProduct({ ...FIXTURE, barcode: "6151100031014" })).toBeNull();
    expect(mapFoodinfoProduct({ ...FIXTURE, productName: "" })).toBeNull();
  });

  it("reads pack sizes and search results however they are wrapped", () => {
    expect(parseQuantity("1L")).toEqual({ size: 1000, drink: true });
    expect(parseQuantity("6 x 330ml")).toEqual({ size: 330, drink: true });
    expect(parseQuantity("1.2kg")).toEqual({ size: 1200, drink: false });
    expect(foodinfoBarcodes({ products: [FIXTURE, { ...FIXTURE, barcode: "123" }, { ...FIXTURE, isActive: false, barcode: "5000112637922" }] })).toEqual(["6151100031013"]);
  });
});

describe("Foodinfo client", () => {
  it("stays off without keys, and without the licence switch", () => {
    expect(foodinfoSettings({}).enabled).toBe(false);
    const noLicence = foodinfoSettings({ FOODINFO_API_KEY: "k", FOODINFO_ENCRYPTION_KEY: "e" });
    expect(noLicence.enabled).toBe(false);
    expect(noLicence.reason).toMatch(/FOODINFO_LICENSED=1/);
    expect(foodinfoSettings({ FOODINFO_API_KEY: "k", FOODINFO_ENCRYPTION_KEY: "e", FOODINFO_LICENSED: "1" }).enabled).toBe(true);
  });

  let h: DbHandle;
  beforeAll(async () => {
    h = await connect();
    await migrate(h.db);
  }, 60_000);
  afterAll(async () => {
    vi.unstubAllGlobals();
    await h?.close();
  });

  const S = foodinfoSettings({ FOODINFO_API_KEY: "test-key", FOODINFO_ENCRYPTION_KEY: "enc", FOODINFO_LICENSED: "1", FOODINFO_MONTHLY_LOOKUPS: "2" });

  it("imports a barcode once, attributed to Foodinfo, and keeps to the monthly budget", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: { headers: Record<string, string> }) => {
      calls.push(url);
      expect(init.headers.Authorization).toBe("Bearer test-key");
      const gtin = url.split("/").pop()!;
      if (gtin === "5000112637922") return new Response(JSON.stringify({ success: false }), { status: 404 });
      return new Response(JSON.stringify({ success: true, data: encryptFoodinfo({ ...FIXTURE, barcode: gtin }, "enc") }), { status: 200 });
    });

    const first = await importFoodinfoBarcode(h.db, "6151100031013", S);
    expect(first).toEqual({ result: "added", productId: "fi-6151100031013" });
    const [p] = await h.db.select().from(schema.products).where(eq(schema.products.id, "fi-6151100031013"));
    expect(p?.source).toBe("foodinfo");
    expect(p?.status).toBe("unverified");
    const [v] = await h.db.select().from(schema.productVersions).where(eq(schema.productVersions.productId, "fi-6151100031013"));
    expect(v?.source).toBe("foodinfo");
    expect(v?.fibreG).toBe(2.5);

    // Already there: no request, no lookup spent.
    expect((await importFoodinfoBarcode(h.db, "6151100031013", S)).result).toBe("exists");
    expect(calls).toHaveLength(1);

    expect((await importFoodinfoBarcode(h.db, "5000112637922", S)).result).toBe("absent");
    // Budget of 2 lookups is now used up: the third new barcode isn't requested.
    expect((await importFoodinfoBarcode(h.db, "5449000000996", S)).result).toBe("budget");
    expect(calls).toHaveLength(2);
    expect((await foodinfoBudget(h.db, S)).lookups).toBe(0);
  }, 30_000);

  it("lists barcodes from a filter without spending lookups", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      expect(url).toBe("https://api.hellofoodinfo.com/v1/products/filter/country?country=Nigeria&page=1&limit=100");
      return new Response(JSON.stringify({ success: true, data: encryptFoodinfo({ products: [FIXTURE] }, "enc") }), { status: 200 });
    });
    expect(await listFoodinfoBarcodes(h.db, "country", "Nigeria", 1, S)).toEqual(["6151100031013"]);
  });

  it("reads a product wrapped as { success, data } inside the envelope (docs › Errors › Troubleshooting)", async () => {
    vi.stubGlobal("fetch", async () =>
      new Response(JSON.stringify({ encrypted: true, data: encryptFoodinfo({ success: true, data: { ...FIXTURE, barcode: "4006381333931" } }, "enc"), timestamp: "2026-11-29T00:00:00Z" }), { status: 200 }),
    );
    const big = { ...S, monthlyLookups: 100 };
    expect(await importFoodinfoBarcode(h.db, "4006381333931", big)).toEqual({ result: "added", productId: "fi-4006381333931" });
  });

  it("asks for a barcode in the form Foodinfo files it under (12-digit UPC, leading 0)", async () => {
    const listed = [{ ...FIXTURE, barcode: "089686130195" }, { ...FIXTURE, barcode: "06156000216829" }];
    expect(foodinfoListedBarcodes(listed)).toEqual([
      { gtin: "0089686130195", listed: "089686130195" },
      { gtin: "6156000216829", listed: "06156000216829" },
    ]);
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url.split("/").pop()!);
      // Like the live API: only the filed form is found.
      if (!url.endsWith("/089686130195")) return new Response(JSON.stringify({ success: false }), { status: 404 });
      return new Response(JSON.stringify({ success: true, data: encryptFoodinfo(listed[0], "enc") }), { status: 200 });
    });
    const big = { ...S, monthlyLookups: 100 };
    expect((await importFoodinfoBarcode(h.db, "0089686130195", big)).result).toBe("absent");
    expect(await importFoodinfoBarcode(h.db, "0089686130195", big, "089686130195")).toEqual({ result: "added", productId: "fi-0089686130195" });
    expect(calls).toEqual(["0089686130195", "089686130195"]);
  });

  it("keeps vitamins, minerals and the pack picture, in our units, and drops unit mix-ups", () => {
    const m = mapFoodinfoProduct({
      ...FIXTURE,
      imageUrl: "https://assets.hellofoodinfo.com/Product_DB/6151100031013_FRONT.webp",
      nutrition: [
        ...FIXTURE.nutrition,
        { nutrient: "Vitamin A", value: 1000, unit: "IU", perBasis: "Per 100g" },
        { nutrient: "Vitamin B₁₂", value: 0.002, unit: "mg", perBasis: "Per 100g" },
        { nutrient: "Thiamin (B1)", value: 0.5, unit: "mg", perBasis: "Per 100g" },
        { nutrient: "Folic Acid", value: 120, unit: "mcg", perBasis: "Per 100g" },
        { nutrient: "Calcium", value: 0.12, unit: "g", perBasis: "Per 100g" },
        { nutrient: "Calcium glycerophosphate", value: 50, unit: "mg", perBasis: "Per 100g" },
        { nutrient: "Iron", value: 4, unit: null, perBasis: "Per 100g" },
        { nutrient: "Zinc", value: 3, unit: "mg ", perBasis: "Per 100g" },
        { nutrient: "Vitamin D", value: 5, unit: "g", perBasis: "Per 100g" },
        { nutrient: "Energy from Fat", value: 130, unit: "kcal", perBasis: "Per 100g" },
      ],
    })!;
    expect(m.normalised.extra).toMatchObject({
      trans_fat_g: 0.1, vitamin_c_mg: 2, vitamin_a_ug: 300, vitamin_b12_ug: 2, thiamin_mg: 0.5, folate_ug: 120, calcium_mg: 120, zinc_mg: 3, sodium_mg: 1100,
    });
    // No unit: not guessed. 5 g of vitamin D per 100 g: a unit mix-up, left out and said so.
    expect(m.normalised.extra.iron_mg).toBeUndefined();
    expect(m.normalised.extra.vitamin_d_ug).toBeUndefined();
    expect(m.normalised.notes.join(" ")).toMatch(/unit mix-up/);
    expect(m.normalised.nutr.energy_kcal).toBe(460);
    expect(m.imageUrl).toBe("https://assets.hellofoodinfo.com/Product_DB/6151100031013_FRONT.webp");
    // Only Foodinfo's asset host: anything else is not stored.
    expect(mapFoodinfoProduct({ ...FIXTURE, imageUrl: "https://example.com/x.png" })!.imageUrl).toBeNull();
    expect(mapFoodinfoProduct({ ...FIXTURE, imageUrl: "javascript:alert(1)" })!.imageUrl).toBeNull();
  });

  it("daily sync: a page of 100 at a time adds new products and brings ours in line, leaving staff edits alone", async () => {
    const big = { ...S, monthlyLookups: 100 };
    const img = "https://assets.hellofoodinfo.com/Product_DB/a.webp";
    const fresh = (barcode: string, more: Record<string, unknown> = {}) => ({ ...FIXTURE, barcode, imageUrl: img, ...more });
    // Already ours from an earlier import (no vitamins, no picture then), one edited by staff since.
    const old = mapFoodinfoProduct({ ...FIXTURE, barcode: "4000000000013", nutrition: FIXTURE.nutrition.filter((r) => r.nutrient !== "Vitamin C") })!;
    await storeExternalProduct(h.db, { ...old, imageUrl: null }, "foodinfo");
    await storeExternalProduct(h.db, mapFoodinfoProduct({ ...FIXTURE, barcode: "4000000000020" })!, "foodinfo");
    const [staff] = await h.db.insert(schema.users).values({ email: "sync-staff@example.com", role: "admin" }).returning({ id: schema.users.id });
    const [edited] = await h.db.select().from(schema.productVersions).where(eq(schema.productVersions.productId, "fi-4000000000020"));
    await h.db.update(schema.productVersions).set({ status: "superseded" }).where(eq(schema.productVersions.id, edited!.id));
    const { id: _i, createdAt: _c, ...rest } = edited!;
    const [mine] = await h.db
      .insert(schema.productVersions)
      .values({ ...rest, versionNo: 2, baseVersionId: edited!.id, name: "Staff name", source: "nutrilens", createdBy: staff!.id, needsSecondReview: false })
      .returning({ id: schema.productVersions.id });
    await h.db.update(schema.products).set({ currentVersionId: mine!.id }).where(eq(schema.products.id, "fi-4000000000020"));

    const pages: Record<string, unknown[]> = {
      "1": [fresh("4000000000013"), fresh("4000000000020"), fresh("4000000000037"), { ...FIXTURE, barcode: "B1-8372" }, ...Array.from({ length: 96 }, () => ({ ...FIXTURE, barcode: "x" }))],
      "2": [fresh("4000000000044")],
    };
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const page = new URL(url).searchParams.get("page")!;
      asked.push(page);
      expect(url).toBe(`https://api.hellofoodinfo.com/v1/products?page=${page}&limit=100`);
      return new Response(JSON.stringify({ success: true, data: encryptFoodinfo(pages[page] ?? [], "enc") }), { status: 200 });
    });
    const before = await foodinfoBudget(h.db, big);

    const first = await syncFoodinfoPage(h.db, big);
    expect(first).toMatchObject({ result: "ok", page: 1, listed: 100, added: 1, updated: 1, kept: 1, skipped: 97, images: 2, nextPage: 2 });
    const [p13] = await h.db.select().from(schema.products).where(eq(schema.products.id, "fi-4000000000013"));
    expect(p13?.imageUrl).toBe(img);
    const v13 = await h.db.select().from(schema.productVersions).where(eq(schema.productVersions.productId, "fi-4000000000013"));
    expect(v13.map((v) => [v.versionNo, v.status]).sort()).toEqual([[1, "superseded"], [2, "live"]]);
    expect(v13.find((v) => v.status === "live")?.extra).toMatchObject({ vitamin_c_mg: 2, trans_fat_g: 0.1 });
    // The staff edit stands (it still gets the picture); the new product came in with everything.
    const [p20] = await h.db.select().from(schema.products).where(eq(schema.products.id, "fi-4000000000020"));
    expect(p20?.currentVersionId).toBe(mine!.id);
    expect(p20?.imageUrl).toBe(img);
    const [p37] = await h.db.select().from(schema.products).where(eq(schema.products.id, "fi-4000000000037"));
    expect(p37).toMatchObject({ source: "foodinfo", status: "unverified", imageUrl: img });

    // Next day: the next page, then back to the start. Same data again changes nothing.
    expect(await syncFoodinfoPage(h.db, big)).toMatchObject({ result: "ok", page: 2, listed: 1, added: 1, nextPage: 1 });
    expect(await syncFoodinfoPage(h.db, big)).toMatchObject({ result: "ok", page: 1, added: 0, updated: 0, unchanged: 2, kept: 1, images: 0 });
    expect(asked).toEqual(["1", "2", "1"]);
    // Three requests, no product lookups.
    const after = await foodinfoBudget(h.db, big);
    expect(before.requests - after.requests).toBe(3);
    expect(after.lookups).toBe(before.lookups);
  }, 60_000);

  it("keeps Foodinfo's own category and processing grade, and the daily sync fills them on records it already has (migration 0022)", async () => {
    const big = { ...S, monthlyLookups: 100 };
    const item = { ...FIXTURE, barcode: "4000000000051", category: "Packaged Foods", subcategory: "Instant Noodles" };
    const mapped = mapFoodinfoProduct(item)!;
    expect(mapped).toMatchObject({ sourceCategory: "Instant Noodles", processingGrade: "Ultra-processed" });
    // No subcategory: the category. Neither, and no grade: nothing is invented.
    expect(mapFoodinfoProduct({ ...item, subcategory: "" })!.sourceCategory).toBe("Packaged Foods");
    expect(mapFoodinfoProduct({ ...item, category: "", subcategory: "", scores: {} })).toMatchObject({ sourceCategory: null, processingGrade: null });

    // An import from before the columns existed, and one a member of staff has edited since.
    await storeExternalProduct(h.db, { ...mapped, sourceCategory: null, processingGrade: null }, "foodinfo");
    const [before] = await h.db.select().from(schema.products).where(eq(schema.products.id, "fi-4000000000051"));
    expect(before).toMatchObject({ sourceCategory: null, processingGrade: null });

    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ success: true, data: encryptFoodinfo([item, { ...item, barcode: "4000000000068" }], "enc") }), { status: 200 }));
    const budget = await foodinfoBudget(h.db, big);
    const r = await syncFoodinfoPage(h.db, big, 1);
    expect(r).toMatchObject({ result: "ok", added: 1 });
    const after = await h.db.select().from(schema.products).where(inArray(schema.products.id, ["fi-4000000000051", "fi-4000000000068"]));
    expect(after).toHaveLength(2);
    for (const p of after) expect(p).toMatchObject({ sourceCategory: "Instant Noodles", processingGrade: "Ultra-processed" });
    // One list request, no product lookup.
    expect((await foodinfoBudget(h.db, big)).lookups).toBe(budget.lookups);
  }, 60_000);

  it("FOODINFO_MADE_IN: the page sync adds only products made there, and says how many it left out", async () => {
    const nigeria = { ...foodinfoSettings({ FOODINFO_API_KEY: "test-key", FOODINFO_ENCRYPTION_KEY: "enc", FOODINFO_LICENSED: "1", FOODINFO_MADE_IN: " nigeria " }) };
    expect(nigeria.madeIn).toBe("nigeria");
    expect(S.madeIn).toBe("");
    const page = [
      { ...FIXTURE, barcode: "4000000000075", countryOfOrigin: "Nigeria" },
      { ...FIXTURE, barcode: "4000000000082", countryOfOrigin: "United Kingdom" },
      { ...FIXTURE, barcode: "4000000000099", countryOfOrigin: "" },
    ];
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ success: true, data: encryptFoodinfo(page, "enc") }), { status: 200 }));
    expect(await syncFoodinfoPage(h.db, nigeria, 1)).toMatchObject({ result: "ok", listed: 3, added: 1, leftOut: 2 });
    const stored = await h.db.select({ id: schema.products.id }).from(schema.products).where(inArray(schema.products.id, ["fi-4000000000075", "fi-4000000000082", "fi-4000000000099"]));
    expect(stored.map((p) => p.id)).toEqual(["fi-4000000000075"]);
    // Without the setting the same page adds the rest.
    expect(await syncFoodinfoPage(h.db, { ...S, monthlyLookups: 100 }, 1)).toMatchObject({ added: 2, leftOut: 0 });
  }, 60_000);

  it("treats 429 as 'busy' (per-minute limit), not as the monthly budget", async () => {
    vi.stubGlobal("fetch", async () => new Response("", { status: 429, headers: { "Retry-After": "30" } }));
    const big = { ...S, monthlyLookups: 100 };
    expect((await importFoodinfoBarcode(h.db, "8710398500206", big)).result).toBe("busy");
    expect(await listFoodinfoBarcodes(h.db, "brand", "Indomie", 1, big)).toBe("busy");
  });

  it("unwraps only the { success, data } wrapper", () => {
    expect(unwrapFoodinfo({ success: true, data: [1] })).toEqual([1]);
    expect(unwrapFoodinfo({ success: false, message: "Not found" })).toBe("absent");
    expect(unwrapFoodinfo({ barcode: "1", data: "x" })).toEqual({ barcode: "1", data: "x" });
    expect(foodinfoSettings({ FOODINFO_PER_MINUTE: "50" }).perMinute).toBe(50);
    expect(foodinfoSettings({}).perMinute).toBe(15);
  });

  it("never calls the API when switched off", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    expect((await importFoodinfoBarcode(h.db, "5449000000996", foodinfoSettings({}))).result).toBe("disabled");
    expect(f).not.toHaveBeenCalled();
  });
});
