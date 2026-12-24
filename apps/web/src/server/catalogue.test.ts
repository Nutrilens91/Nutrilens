import { describe, expect, it } from "vitest";
import { csvRecords, parseCsv } from "@/lib/csv-parse";
import { chromeIntentUrl, detectInAppBrowser, cameraProblem } from "@/lib/in-app-browser";
import { matchConfidence, sourceBadge } from "@/lib/catalogue-types";
import { parseProductInput, prepare, productSlug, secondReviewReasons, type LiveValues } from "@/lib/product-form";
import { assess, parseIngredients } from "@nutrilens/rules";
import { allergenWords, mapOffProduct, mapOffSearchHits } from "./off-map";
import { OFF_FIXTURES, offFixtureSearch } from "./off-fixtures";
import { canonicalNeeds, Lru, profileHash, resultKey } from "./result-cache";
import { cacheControlFor, isPublicPath } from "./route-policy";

describe("Open Food Facts mapping (D4/D5, H13)", () => {
  const off = mapOffProduct("2000000000077", OFF_FIXTURES["2000000000077"])!;

  it("normalises kJ and sodium and keeps the label as printed", () => {
    expect(off.normalised.nutr.energy_kcal).toBe(450);
    expect(off.normalised.nutr.salt_g).toBe(2.75);
    expect(off.label.energyKj).toBe(1883);
    expect(off.label.sodium).toBe(1.1);
  });

  it("maps the most specific category, the first brand and the pack size", () => {
    expect(off.categoryId).toBe("instant-noodles");
    expect(off.brand).toBe("Fixture Foods");
    expect(off.packSize).toBe(70);
    expect(off.kind).toBe("food");
  });

  it("keeps OFF's declared allergens as an allergy statement and traces as 'may contain'", () => {
    expect(off.ingredientsText).toMatch(/Allergy advice: gluten, crustaceans$/);
    expect(off.mayContain).toBe("May contain milk");
  });

  it("marks the source and links to OFF for attribution", () => {
    expect(off.sourceRef).toBe("https://world.openfoodfacts.org/product/2000000000077");
    expect(off.normalised.notes.join(" ")).toMatch(/Open Food Facts/);
  });

  it("returns null for not-found or nameless products, and treats ml as a drink", () => {
    expect(mapOffProduct("1", { status: 0 })).toBeNull();
    expect(mapOffProduct("1", { status: 1, product: { brands: "x" } })).toBeNull();
    const drink = mapOffProduct("1", { status: 1, product: { product_name: "Malt", product_quantity: 33, product_quantity_unit: "cl", nutriments: { sugars_100g: 9 } } })!;
    expect(drink.kind).toBe("drink");
    expect(drink.packSize).toBe(330);
    // No tags: the name is enough (categorise.ts). Before, this stayed uncategorised.
    expect(drink.categoryId).toBe("malt-drinks");
    expect(drink.normalised.notes.join(" ")).toMatch(/per 100 ml/);
  });

  it("leaves a pack size off when it is bigger than anything a shop sells (walk-through 2026-12-24)", () => {
    // Open Food Facts gives this pack of instant noodles as 70 kg; it was listed as "70000 g".
    const noodles = mapOffProduct("6156000126258", { status: 1, product: { product_name: "Minimize noodles", product_quantity: 70, product_quantity_unit: "kg" } })!;
    expect(noodles.packSize).toBeNull();
    // A 50 kg sack of rice is real.
    const rice = mapOffProduct("2", { status: 1, product: { product_name: "Parboiled rice", product_quantity: 50, product_quantity_unit: "kg" } })!;
    expect(rice.packSize).toBe(50000);
  });

  it("uses per-serving values only with a serving size", () => {
    const p = mapOffProduct("1", { status: 1, product: { product_name: "Biscuit", nutriments: { sugars_serving: 3 }, serving_quantity: 30 } })!;
    expect(p.basis).toBe("serving");
    expect(p.normalised.nutr.sugars_g).toBe(10);
  });

  it("imports a product from any country, not only Nigeria", () => {
    const spread = mapOffProduct("5000000000012", OFF_FIXTURES["5000000000012"])!;
    expect(spread.name).toBe("Hazelnut Cocoa Spread");
    expect(spread.categoryId).toBe("spreads");
    // en:nuts is OFF's tree-nut tag (audit C2: it used to become a bare "nuts").
    expect(spread.ingredientsText).toMatch(/Allergy advice: milk, tree nuts, soybeans$/);
  });

  it("maps allergen and trace tags, including untranslated ones, to words the rules match (audit C2)", () => {
    expect(allergenWords(["en:nuts", "en:eggs", "en:sesame-seeds", "fr:lait", "fr:fruits-à-coque", "es:trigo", "en:something-new"])).toEqual([
      "tree nuts", "egg", "sesame", "milk", "tree nuts", "wheat", "something new",
    ].filter((w, i, a) => a.indexOf(w) === i));
    const p = mapOffProduct("1", {
      status: 1,
      product: { product_name: "Biscuit", ingredients_text: "Sugar", allergens_tags: ["fr:lait"], traces_tags: ["en:nuts"] },
    })!;
    expect(p.ingredientsText).toBe("Sugar. Allergy advice: milk");
    expect(p.mayContain).toBe("May contain tree nuts");
  });

  it("notes when OFF only has the list in another language (audit C1)", () => {
    const fr = mapOffProduct("1", { status: 1, product: { product_name: "Biscuit", ingredients_text: "Farine de blé, sucre", ingredients_lc: "fr" } })!;
    expect(fr.normalised.notes.join(" ")).toMatch(/isn't in English \(language: fr\)/);
    const en = mapOffProduct("1", { status: 1, product: { product_name: "Biscuit", ingredients_text: "Farine", ingredients_text_en: "Wheat flour", ingredients_lc: "fr" } })!;
    expect(en.ingredientsText).toBe("Wheat flour");
    expect(en.normalised.notes.join(" ")).not.toMatch(/isn't in English/);
  });

  it("an OFF product with only a French list is unchecked for an allergy, end to end (audit C1)", () => {
    const fr = mapOffProduct("1", {
      status: 1,
      product: { product_name: "Biscuit", ingredients_text: "Farine de blé, sucre, lait écrémé en poudre, beurre", ingredients_lc: "fr", nutriments: { sugars_100g: 30, fat_100g: 20, "saturated-fat_100g": 10, salt_100g: 0.5 } },
    })!;
    const parsed = parseIngredients(fr.ingredientsText);
    const product = {
      id: "fr", name: fr.name, brand: fr.brand, categoryId: fr.categoryId, categoryName: "", kind: fr.kind, packSize: 100,
      verified: false, completeness: 5, ingredients: parsed.items.map((i) => i.text), allergyAdvice: parsed.advice, mayContain: fr.mayContain,
      nutr: fr.normalised.nutr,
    };
    expect(assess(product, { conditions: [], sensitivities: ["milk"] }).status).toBe("insufficient");
  });
});

describe("Open Food Facts name search (worldwide)", () => {
  it("maps hits from any country, with readable countries and a Nigeria flag", () => {
    const hits = mapOffSearchHits({
      hits: [
        { code: "3017620422003", product_name: "Nutella", brands: ["Ferrero", "Nutella"], countries_tags: ["en:belgium", "en:france", "en:germany", "en:luxembourg"] },
        { code: "0089686122015", product_name_en: "Indomie chicken", product_name: "x", brands: "Indomie", countries_tags: ["en:nigeria"] },
        { code: "089686122015", product_name: "UPC-A form of the same barcode" },
      ],
    });
    expect(hits).toEqual([
      { gtin: "3017620422003", name: "Nutella", brand: "Ferrero", taggedNigeria: false, countries: ["Belgium", "France", "Germany"] },
      // Names in consistent title case (fix plan P4-14).
      { gtin: "0089686122015", name: "Indomie Chicken", brand: "Indomie", taggedNigeria: true, countries: ["Nigeria"] },
    ]);
  });

  it("drops bad check digits, in-store codes, nameless hits, excluded barcodes and garbage", () => {
    const body = {
      hits: [
        { code: "3017620422004", product_name: "Typo" },
        { code: "2000000046699", product_name: "In-store code" },
        { code: "5000000000012" },
        { code: "4006381333931", product_name: "Already ours" },
        null,
        "x",
      ],
    };
    expect(mapOffSearchHits(body, ["4006381333931"])).toEqual([]);
    expect(mapOffSearchHits(null)).toEqual([]);
    expect(mapOffSearchHits({ hits: "nope" })).toEqual([]);
  });

  it("caps the number of hits", () => {
    const hits = Array.from({ length: 20 }, (_, i) => ({ code: "4006381333931", product_name: `Product ${i}` }));
    expect(mapOffSearchHits({ hits })).toHaveLength(1); // duplicates collapse
    expect(mapOffSearchHits(offFixtureSearch("fixture foods"))).toEqual([
      { gtin: "5000000000012", name: "Hazelnut Cocoa Spread", brand: "Fixture Foods", taggedNigeria: false, countries: ["United Kingdom", "France"] },
    ]);
  });
});

describe("source badge and match confidence (F7/F8)", () => {
  it("labels the source on one trust scale (fix plan P0-07, P1-09)", () => {
    expect(sourceBadge({ status: "verified", source: "nutrilens" })).toBe("Checked against pack");
    expect(sourceBadge({ status: "verified", source: "off", trust: "auto_checked" })).toBe("Auto-checked import");
    expect(sourceBadge({ status: "unverified", source: "foodinfo" })).toBe("Auto-checked import");
    expect(sourceBadge({ status: "unverified", source: "off" })).toBe("Community data");
    expect(sourceBadge({ status: "unverified", source: "nutrilens" })).toBe("Community data");
  });
  it("is only confident for an exact barcode match on our own data", () => {
    expect(matchConfidence("scan", "nutrilens").level).toBe("high");
    expect(matchConfidence("scan", "off").level).toBe("medium");
    expect(matchConfidence("search", "nutrilens").level).toBe("medium");
  });
});

describe("in-app browsers (W4)", () => {
  it.each([
    ["Mozilla/5.0 (Linux; Android 13; SM-A135F; wv) AppleWebKit/537.36 Version/4.0 Chrome/120 Mobile Safari/537.36 WhatsApp/2.24", "WhatsApp"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 300.0", "Instagram"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 [FBAN/FBIOS;FBAV/440.0]", "Facebook"],
    ["Mozilla/5.0 (Linux; Android 12; wv) AppleWebKit/537.36 Chrome/119 Mobile Safari/537.36 musical_ly_2023", "TikTok"],
    ["Mozilla/5.0 (Linux; Android 12; Infinix X6816; wv) AppleWebKit/537.36 Version/4.0 Chrome/119 Mobile Safari/537.36", "an app"],
  ])("detects %s", (ua, app) => expect(detectInAppBrowser(ua)).toBe(app));

  it.each([
    "Mozilla/5.0 (Linux; Android 13; TECNO KI5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120 Mobile/15E148",
  ])("leaves real browsers alone: %s", (ua) => expect(detectInAppBrowser(ua)).toBeNull());

  it("builds a Chrome intent link and classifies camera errors", () => {
    expect(chromeIntentUrl("https://nutrilens.ng/browse/scan?x=1")).toBe("intent://nutrilens.ng/browse/scan?x=1#Intent;scheme=https;package=com.android.chrome;end");
    expect(chromeIntentUrl("javascript:alert(1)")).toBeNull();
    expect(cameraProblem({ name: "NotAllowedError" })).toBe("denied");
    expect(cameraProblem({ name: "NotFoundError" })).toBe("no_camera");
  });
});

describe("catalogue editor input (A3) and four-eyes (A2)", () => {
  const form = {
    name: "Chicken Noodles",
    brand: "Demo",
    categoryId: "instant-noodles",
    kind: "food",
    basis: "100g",
    packSize: "70",
    ingredientsText: "Wheat flour, palm oil, salt",
    mayContain: "",
    energyKj: "1883",
    fat: "17",
    saturates: "8",
    sugars: "3",
    sodium: "1.1",
    carbs: "60",
    protein: "9",
  };

  it("parses and normalises a label", () => {
    const r = parseProductInput(form);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const p = prepare(r.value);
    expect(p.normalised.nutr.energy_kcal).toBe(450);
    expect(p.normalised.nutr.salt_g).toBe(2.75);
    expect(p.completeness).toBe(6);
    expect(p.normalised.problems).toEqual([]);
  });

  it("rejects bad input with readable errors", () => {
    const r = parseProductInput({ ...form, name: "", categoryId: "uncategorised", fat: "1,2,3", barcode: "123", basis: "serving" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.join(" ")).toMatch(/Name is required/);
    expect(r.errors.join(" ")).toMatch(/category/);
    expect(r.errors.join(" ")).toMatch(/Fat must be a number/);
    expect(r.errors.join(" ")).toMatch(/barcode/);
    expect(r.errors.join(" ")).toMatch(/serving size is required/);
  });

  const parsed = parseProductInput(form);
  if (!parsed.ok) throw new Error("fixture");
  const base = parsed.value;
  const nutr = prepare(base).normalised.nutr;
  const live: LiveValues = { kind: "food", ingredientsText: base.ingredientsText, mayContain: "", categoryId: "instant-noodles", nutr };

  it("a new product always needs a second reviewer", () => {
    expect(secondReviewReasons(null, base, nutr, false)).toEqual(["New product"]);
  });

  it("a typo fix in the name goes live directly", () => {
    expect(secondReviewReasons(live, { ...base, name: "Chicken Noodle" }, nutr, true)).toEqual([]);
  });

  it("allergen-relevant, band-moving, category and verification changes need a second reviewer", () => {
    expect(secondReviewReasons(live, { ...base, ingredientsText: "Wheat flour, palm oil, salt, shrimp" }, nutr, true)).toContain("Ingredients changed");
    expect(secondReviewReasons(live, { ...base, mayContain: "May contain milk" }, nutr, true)).toContain('"May contain" changed');
    expect(secondReviewReasons(live, { ...base, categoryId: "pasta" }, nutr, true)).toContain("Category changed");
    expect(secondReviewReasons(live, { ...base, verify: true }, nutr, false)).toContain("Marks the product as verified");
    expect(secondReviewReasons(live, base, { ...nutr, salt_g: 0.2 }, true).join(" ")).toMatch(/salt band changed/);
  });

  it("a value change inside the same band doesn't need a second reviewer", () => {
    expect(secondReviewReasons(live, base, { ...nutr, salt_g: 2.6 }, true)).toEqual([]);
  });

  it("whitespace or case in ingredients isn't a change", () => {
    expect(secondReviewReasons(live, { ...base, ingredientsText: "wheat  flour, Palm oil, salt" }, nutr, true)).toEqual([]);
  });

  it("makes readable, safe product ids", () => {
    expect(productSlug("Démo Foods!", "Chicken <Noodles>", "AB12cd")).toBe("demo-foods-chicken-noodles-ab12cd");
    expect(productSlug("", "", "x1")).toBe("product-x1");
  });
});

describe("CSV import parser", () => {
  it("handles quotes, commas and newlines inside fields, and CRLF", () => {
    const rows = parseCsv('name,ingredients\r\n"Noodles","Wheat flour, palm oil (refined), ""salt"""\r\n"Two\nlines",x\r\n');
    expect(rows).toEqual([
      ["name", "ingredients"],
      ["Noodles", 'Wheat flour, palm oil (refined), "salt"'],
      ["Two\nlines", "x"],
    ]);
  });
  it("maps rows to the header and caps the row count", () => {
    const { header, records } = csvRecords("﻿Name , Brand\nA,B\n\nC,D\n", 1);
    expect(header).toEqual(["name", "brand"]);
    expect(records).toEqual([{ name: "A", brand: "B" }]);
  });
});

describe("result cache keys (H16)", () => {
  const needs = { conditions: ["diabetes" as const], sensitivities: ["peanut" as const], customAvoid: ["Ugu"] };

  it("ignores order and case, but not content", () => {
    expect(canonicalNeeds({ conditions: [], sensitivities: ["peanut", "milk"], customAvoid: ["Ugu", "ugu "] })).toBe(
      canonicalNeeds({ conditions: [], sensitivities: ["milk", "peanut"], customAvoid: ["ugu"] }),
    );
  });

  it("changes when the profile, the user, the rules or the product version change", () => {
    const h = profileHash("secret", "u1", needs);
    expect(profileHash("secret", "u1", { ...needs, sensitivities: [] })).not.toBe(h);
    expect(profileHash("secret", "u2", needs)).not.toBe(h);
    expect(profileHash("other-secret", "u1", needs)).not.toBe(h);
    expect(resultKey("v1", "2026.11.2", h)).not.toBe(resultKey("v2", "2026.11.2", h));
    expect(resultKey("v1", "2026.11.2", h)).not.toBe(resultKey("v1", "2026.12.1", h));
  });

  it("doesn't reveal the needs (keyed hash, no plain text)", () => {
    const h = profileHash("secret", "u1", needs);
    expect(h).not.toMatch(/diabetes|peanut/);
    expect(h).toHaveLength(22);
  });

  it("LRU evicts the oldest entry", () => {
    const c = new Lru<number>(2);
    c.set("a", 1);
    c.set("b", 2);
    c.get("a");
    c.set("c", 3);
    expect(c.get("b")).toBeUndefined();
    expect(c.get("a")).toBe(1);
    expect(c.size).toBe(2);
  });
});

describe("route policy for Phase 3 pages (W1/W2)", () => {
  it.each([
    ["/browse", true],
    ["/browse/scan", true],
    ["/compare", true],
    ["/help/allergies", true],
    ["/scan", false],
    ["/search", false],
    ["/scans/abc", false],
    ["/admin/products", false],
    ["/api/scans", false],
  ])("%s public=%s", (path, pub) => {
    expect(isPublicPath(path)).toBe(pub);
    expect(cacheControlFor(path) === null).toBe(pub);
  });
});
