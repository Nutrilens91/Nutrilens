import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { assess, type Product } from "@nutrilens/rules";
import { decrypt, encrypt } from "./crypto";
import { parseQuantity } from "./foodinfo-map";
import { allergenWords, mapOffProduct } from "./off-map";
import { redactRequest } from "./redact";
import { parseNeeds, readStoredNeeds, UNREADABLE_NEED, UNREADABLE_NEEDS } from "./validate";

/** Regression tests for the web findings of the re-audit of 2026-11-23. */

const milkDrink: Product = {
  id: "p",
  name: "Milk drink",
  brand: "Test",
  categoryId: "milk",
  categoryName: "Milk",
  kind: "drink",
  packSize: 250,
  verified: true,
  completeness: 6,
  ingredients: ["Milk", "Sugar"],
  mayContain: "",
  nutr: { energy_kcal: 60, fat_g: 1, saturates_g: 0.5, sugars_g: 5, salt_g: 0.1 },
};

describe("H1: a stored profile that can't be read is never 'no needs'", () => {
  it("keeps an id this code doesn't know, and the result says the checks couldn't run", () => {
    const stored = { conditions: ["diabetes"], sensitivities: ["milk", "from_a_newer_version"], customAvoid: ["palm oil"] };
    expect(parseNeeds(stored)).toBeNull();
    const needs = readStoredNeeds(stored);
    expect(needs.conditions).toEqual(["diabetes"]);
    expect(needs.sensitivities).toEqual(["milk", "from_a_newer_version", UNREADABLE_NEED]);
    expect(needs.customAvoid).toEqual(["palm oil"]);
    // The allergy it does know is still caught.
    expect(assess(milkDrink, needs).status).toBe("not_suitable");
    // Named neutrally: a name saying "milk" is itself evidence of milk now (Retest 1 N2).
    const rice = assess({ ...milkDrink, name: "Rice drink", ingredients: ["Rice"] }, needs);
    expect(rice.status).toBe("insufficient");
    expect(rice.unchecked).toBe(true);
  });

  it("garbage gives the unreadable profile, not a general score", () => {
    for (const bad of [null, "x", 5, []]) expect(readStoredNeeds(bad).sensitivities).toContain(UNREADABLE_NEED);
    const a = assess({ ...milkDrink, ingredients: ["Rice"] }, UNREADABLE_NEEDS);
    expect(a.status).toBe("insufficient");
    expect(a.score).toBeNull();
  });

  it("a valid profile reads back unchanged", () => {
    const ok = { conditions: ["kidney"], sensitivities: ["egg"], customAvoid: [] };
    expect(readStoredNeeds(ok)).toEqual(ok);
  });

  it("a one-letter avoid word is refused when saving (the matcher would never check it)", () => {
    expect(parseNeeds({ conditions: [], sensitivities: [], customAvoid: ["c"] })).toBeNull();
    expect(parseNeeds({ conditions: [], sensitivities: [], customAvoid: ["ox"] })?.customAvoid).toEqual(["ox"]);
  });
});

describe("H3: an empty value from Open Food Facts is missing, not zero", () => {
  const body = (nutriments: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    status: 1,
    product: { product_name: "Malt drink", brands: "Test", quantity: "330 ml", product_quantity: 330, product_quantity_unit: "ml", nutriments, ...extra },
  });

  it("sugars '' stays unknown (was 0 g: 'Low sugar' for diabetes)", () => {
    const off = mapOffProduct("2000000000015", body({ "energy-kcal_100g": 60, fat_100g: 0, "saturated-fat_100g": 0, sugars_100g: "", salt_100g: " " }))!;
    expect(off.normalised.nutr.sugars_g).toBeNull();
    expect(off.normalised.nutr.salt_g).toBeNull();
    expect(off.normalised.nutr.fat_g).toBe(0);
  });

  it("a drink powder is food, scored per 100 g", () => {
    const powder = mapOffProduct("2000000000015", {
      status: 1,
      product: { product_name: "Instant milk powder", brands: "Test", categories_tags: ["en:beverages", "en:dehydrated-beverages", "en:milk-powders"], nutriments: {} },
    })!;
    expect(powder.kind).toBe("food");
    const bottle = mapOffProduct("2000000000015", body({}, { categories_tags: ["en:beverages"] }))!;
    expect(bottle.kind).toBe("drink");
  });

  it("'en:none' isn't an allergen ('May contain none')", () => {
    expect(allergenWords(["en:none"])).toEqual([]);
    expect(allergenWords(["en:milk", "en:none"])).toEqual(["milk"]);
  });
});

describe("M3: Foodinfo multipacks", () => {
  it("'12 x 70g' is 70 g a pack (was 170 g)", () => {
    expect(parseQuantity("12 x 70g")).toEqual({ size: 70, drink: false });
    expect(parseQuantity("24 x 50cl")).toEqual({ size: 500, drink: true });
    expect(parseQuantity("6 x 330ml")).toEqual({ size: 330, drink: true });
  });
});

describe("security", () => {
  it("the referer's query string is redacted in logs (it can carry a reset token)", () => {
    const r = redactRequest({ path: "/api/auth/reset", method: "POST", headers: { referer: "https://nutrilens.ng/reset-password?token=abc.def" } });
    expect(r.headers.referer).toBe("https://nutrilens.ng/reset-password?token=…");
  });

  it("a truncated GCM tag is refused", () => {
    const key = randomBytes(32).toString("base64");
    const enc = encrypt("secret", key, "health:u");
    expect(decrypt(enc, key, "health:u")).toBe("secret");
    const parts = enc.split(":");
    const tagAt = parts.length - 2;
    parts[tagAt] = Buffer.from(parts[tagAt]!, "base64").subarray(0, 4).toString("base64");
    expect(() => decrypt(parts.join(":"), key, "health:u")).toThrow();
  });
});
