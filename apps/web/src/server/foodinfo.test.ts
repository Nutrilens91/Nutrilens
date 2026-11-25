import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { assess, joinPrecautions, parseIngredients } from "@nutrilens/rules";
import { connect, eq, migrate, schema, type DbHandle } from "@nutrilens/db";
import { decryptFoodinfo, encryptFoodinfo } from "./foodinfo-crypto";
import { foodinfoBarcodes, mapFoodinfoProduct, parseQuantity } from "./foodinfo-map";
import { foodinfoBudget, foodinfoSettings, importFoodinfoBarcode, listFoodinfoBarcodes } from "./foodinfo";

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

describe("Foodinfo envelope (AES-256-GCM, PBKDF2-SHA512)", () => {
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

  it("never calls the API when switched off", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    expect((await importFoodinfoBarcode(h.db, "5449000000996", foodinfoSettings({}))).result).toBe("disabled");
    expect(f).not.toHaveBeenCalled();
  });
});
