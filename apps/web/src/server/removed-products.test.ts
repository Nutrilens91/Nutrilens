import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, eq, migrate, schema, type DbHandle } from "@nutrilens/db";
import { storeExternalProduct } from "./external-import";
import { POPULAR_SNAPSHOT, popularImport, seedPopularProducts } from "./popular-seed";
import {
  applyRemoval,
  applyRestore,
  ingredientCount,
  planRemoval,
  removalReason,
  removedBarcodes,
  restoredIds,
  restoreScope,
  type RemovalRow,
} from "./removed-products";

/** Catalogue clean-up of 2026-11-26: the rule, the removal, and that removed products stay out. */

let h: DbHandle;

beforeAll(async () => {
  h = await connect();
  await migrate(h.db);
}, 60_000);

afterAll(async () => {
  await h?.close();
});

const base = { status: "unverified", source: "off", reviewNote: null, isDemo: false, categoryId: "biscuits" };

describe("removal rule", () => {
  it("counts ingredients with the label parser", () => {
    expect(ingredientCount("")).toBe(0);
    expect(ingredientCount("Wheat flour, sugar, palm oil (antioxidant: E320), salt")).toBe(4);
    expect(ingredientCount("Natural mineral water")).toBe(1);
  });

  it("keeps 3 or more ingredients, removes fewer or none", () => {
    expect(removalReason({ ...base, ingredientsText: "" })).toBe("no_ingredients");
    expect(removalReason({ ...base, ingredientsText: "Wheat flour, sugar" })).toBe("too_few_ingredients");
    expect(removalReason({ ...base, ingredientsText: "Wheat flour, sugar, palm oil" })).toBeNull();
  });

  it("keeps a single-ingredient staple, but not one with no list", () => {
    expect(removalReason({ ...base, categoryId: "rice", ingredientsText: "Rice" })).toBeNull();
    expect(removalReason({ ...base, categoryId: "water", ingredientsText: "Natural mineral water" })).toBeNull();
    expect(removalReason({ ...base, categoryId: "rice", ingredientsText: "" })).toBe("no_ingredients");
  });

  it("counts ingredients without relying on commas (A1)", () => {
    expect(ingredientCount("wheat flour cassava flour vegetable oil")).toBe(3);
    expect(ingredientCount("whole milk from cow, water stabilisers")).toBe(3);
    expect(ingredientCount("Water, Whole Miik Powder Skimmed Milk Stabilzers (EX0 145.")).toBeGreaterThanOrEqual(3);
    expect(ingredientCount("Skimmed milk powder")).toBe(1);
    expect(ingredientCount("RH 60")).toBe(1);
  });

  it("keeps a staple with no list when its nutrition panel is complete (A1)", () => {
    const panel = { energy_kcal: 900, fat_g: 100, saturates_g: 15, sugars_g: 0, salt_g: 0 };
    const partial = { ...panel, salt_g: null };
    for (const categoryId of ["cooking-oil", "rice", "sugar", "flour", "milk", "milk-powder"]) {
      expect(removalReason({ ...base, categoryId, ingredientsText: "", nutr: panel }), categoryId).toBeNull();
      expect(removalReason({ ...base, categoryId, ingredientsText: "", nutr: partial }), categoryId).toBe("no_ingredients");
    }
    // A single-fat spread is a staple; peanut butter and margarine aren't.
    expect(removalReason({ ...base, categoryId: "spreads", name: "Pure Ghee", ingredientsText: "", nutr: panel })).toBeNull();
    expect(removalReason({ ...base, categoryId: "spreads", name: "Peanut Butter Creamy", ingredientsText: "", nutr: panel })).toBe("no_ingredients");
    expect(removalReason({ ...base, categoryId: "spreads", name: "Vitality Margarine", ingredientsText: "", nutr: panel })).toBe("no_ingredients");
    // Not a staple: a full panel isn't enough without a list.
    expect(removalReason({ ...base, categoryId: "instant-noodles", ingredientsText: "", nutr: panel })).toBe("no_ingredients");
  });

  it("keeps plain water with no list and no panel (A1: Faro, Pure Life)", () => {
    for (const name of ["Faro Table Water", "Nestle Pure Life", "Pure Life Water"])
      expect(removalReason({ ...base, categoryId: "water", name, ingredientsText: "" }), name).toBeNull();
    expect(removalReason({ ...base, categoryId: "water", name: "Strawberry Flavoured Water", ingredientsText: "" })).toBe("no_ingredients");
  });

  it("removes none of the staples named in the task list, as exported on 26 November (A1)", () => {
    const rows = (JSON.parse(readFileSync(join(__dirname, "../../../../data/removed-products-2026-11-26.json"), "utf8")) as { products: RemovalRow[] }).products;
    const named = rows.filter((r) => /^(faro table water|nestle pure life|pure life water|nido full cream milk powder|hollandia evap full cream evaporated milk|hollandia slim partially skimmed evaporated milk)$/i.test(r.name));
    expect(named.length).toBe(6);
    for (const r of named)
      expect(removalReason({ ...base, status: r.status, source: r.source, categoryId: r.category, name: r.name, ingredientsText: r.ingredientsText, nutr: r.nutrition }), r.name).toBeNull();
  });

  it("never removes pack-checked or demo products", () => {
    expect(removalReason({ ...base, status: "verified", source: "nutrilens", reviewNote: "Checked against pack", ingredientsText: "" })).toBeNull();
    expect(removalReason({ ...base, isDemo: true, ingredientsText: "" })).toBeNull();
    // Bulk-verified imports are auto-checked, not pack-checked: the rule applies.
    expect(removalReason({ ...base, status: "verified", reviewNote: "Bulk-verified from Open Food Facts (2026-11-17)", ingredientsText: "" })).toBe("no_ingredients");
  });
});

describe("removal", () => {
  it("hides the products, records them, and a restart's seeding doesn't bring them back", async () => {
    await seedPopularProducts(h.db, [POPULAR_SNAPSHOT]);
    const plan = await planRemoval(h.db);
    const victim = plan.remove[0];
    expect(victim, "the snapshot should contain at least one product the rule removes").toBeTruthy();
    const n = await applyRemoval(h.db, [victim!.id], "test.json");
    expect(n).toBe(1);

    const [p] = await h.db.select().from(schema.products).where(eq(schema.products.id, victim!.id));
    expect(p!.status).toBe("rejected");
    if (victim!.barcode) {
      expect((await removedBarcodes(h.db, [victim!.barcode])).has(victim!.barcode)).toBe(true);
      // Re-seeding skips it: still one row, still rejected.
      await seedPopularProducts(h.db, [POPULAR_SNAPSHOT]);
      const rows = await h.db.select().from(schema.products).where(eq(schema.products.barcode, victim!.barcode));
      expect(rows.map((r) => r.status)).toEqual(["rejected"]);
    }
    // A second plan doesn't list it again.
    expect((await planRemoval(h.db)).remove.some((r) => r.id === victim!.id)).toBe(false);
  });

  it("a restore puts products back with their ids, and the clean-up leaves them alone (A2)", async () => {
    const plan = await planRemoval(h.db);
    const victim = plan.remove[0]!;
    await applyRemoval(h.db, [victim.id], "test.json");
    expect(await applyRestore(h.db, [victim], "test.json")).toBe(1);

    const [p] = await h.db.select().from(schema.products).where(eq(schema.products.id, victim.id));
    expect(p!.status).toBe(victim.status);
    expect(await h.db.select().from(schema.removedProducts).where(eq(schema.removedProducts.productId, victim.id))).toEqual([]);
    expect((await restoredIds(h.db)).has(victim.id)).toBe(true);
    if (victim.barcode) expect((await removedBarcodes(h.db, [victim.barcode])).size).toBe(0);
    // The rule would still remove it, but a restore is the product owner's decision.
    expect((await planRemoval(h.db)).remove.some((r) => r.id === victim.id)).toBe(false);
    // Twice is harmless.
    expect(await applyRestore(h.db, [victim], "test.json")).toBe(0);
  });

  it("restore scopes: 'named' leaves out uncategorised and junk names; 'panel' needs a full panel (A2)", () => {
    const row = (o: Partial<RemovalRow>): RemovalRow =>
      ({ id: "x", name: "Golden Morn", brand: "Nestlé", category: "breakfast-cereals", nutrition: { energy_kcal: 1, fat_g: 1, saturates_g: 1, sugars_g: 1, salt_g: 1 }, ...o }) as RemovalRow;
    const rows = [row({ id: "a" }), row({ id: "b", category: "uncategorised" }), row({ id: "c", name: "Milo", brand: "Milo" }), row({ id: "d", nutrition: {} })];
    expect(restoreScope(rows, "all").map((r) => r.id)).toEqual(["a", "b", "c", "d"]);
    expect(restoreScope(rows, "named").map((r) => r.id)).toEqual(["a", "d"]);
    expect(restoreScope(rows, "panel").map((r) => r.id)).toEqual(["a"]);
  });

  it("an outside import (Open Food Facts, Foodinfo) of a removed barcode is refused", async () => {
    const imp = popularImport(POPULAR_SNAPSHOT.products[0]!)!;
    const gtin = "2999999999991";
    await h.db.insert(schema.removedProducts).values({ productId: `off-${gtin}`, barcode: gtin, reason: "no_ingredients" });
    expect(await storeExternalProduct(h.db, { ...imp, gtin }, "off")).toBe(false);
    expect(await h.db.select().from(schema.products).where(eq(schema.products.barcode, gtin))).toEqual([]);
    // Any other barcode still imports.
    expect(await storeExternalProduct(h.db, { ...imp, gtin: "2999999999984" }, "off")).toBe(true);
  });
});
