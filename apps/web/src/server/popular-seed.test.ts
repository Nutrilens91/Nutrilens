import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseBarcode } from "@nutrilens/rules";
import { connect, eq, migrate, schema, type DbHandle } from "@nutrilens/db";
import { categorise, NOT_FOOD } from "./categorise";
import { NIGERIA_SNAPSHOT, POPULAR_SNAPSHOT, popularImport, seedPopularProducts, snapshotEntries } from "./popular-seed";

/** The popular-products snapshot: every entry usable and plausible; seeding is unverified and idempotent. */

let h: DbHandle;

beforeAll(async () => {
  h = await connect();
  await migrate(h.db);
}, 60_000);

afterAll(async () => {
  await h?.close();
});

describe("popular products snapshot", () => {
  const entries = POPULAR_SNAPSHOT.products;

  it("has unique, valid barcodes", () => {
    expect(entries.length).toBeGreaterThanOrEqual(30);
    expect(new Set(entries.map((e) => e.gtin)).size).toBe(entries.length);
    // Stored as the scanner normalises them, so a scan finds the seeded product.
    for (const e of entries) expect(parseBarcode(e.gtin), e.gtin).toEqual({ ok: true, gtin: e.gtin });
  });

  it("every entry maps to a named, categorised product with plausible per-100 values", async () => {
    const cats = new Set((await h.db.select().from(schema.categories)).map((c) => c.id));
    for (const e of entries) {
      const p = popularImport(e);
      expect(p, e.gtin).not.toBeNull();
      const { nutr } = p!.normalised;
      expect(p!.name && p!.brand, e.gtin).toBeTruthy();
      expect(cats.has(p!.categoryId) && p!.categoryId !== "uncategorised", `${e.gtin} ${p!.categoryId}`).toBe(true);
      expect(p!.normalised.problems, e.gtin).toEqual([]);
      expect(nutr.energy_kcal, e.gtin).not.toBeNull();
      expect(nutr.sugars_g, e.gtin).not.toBeNull();
      const kcal = nutr.energy_kcal!;
      expect(kcal, e.gtin).toBeLessThanOrEqual(900);
      // Sugar and fat can't supply more energy than the label states.
      expect(nutr.sugars_g! * 4, e.gtin).toBeLessThanOrEqual(kcal * 1.1 + 2);
      if (nutr.fat_g !== null) expect(nutr.fat_g * 9, e.gtin).toBeLessThanOrEqual(kcal * 1.1 + 5);
      if (nutr.salt_g !== null) expect(nutr.salt_g, e.gtin).toBeLessThanOrEqual(70);
    }
  });

  it("the Nigeria snapshot: attributed, valid unique barcodes, every entry has a name (details may be missing)", () => {
    const n = NIGERIA_SNAPSHOT.products;
    expect(n.length).toBeGreaterThanOrEqual(100);
    expect(NIGERIA_SNAPSHOT.licence).toMatch(/Open Database Licence/);
    expect(new Set(n.map((e) => e.gtin)).size).toBe(n.length);
    for (const e of n) {
      expect(parseBarcode(e.gtin), e.gtin).toEqual({ ok: true, gtin: e.gtin });
      expect(e.gtin, "no in-store codes").not.toMatch(/^0?2/);
      // Things that aren't food (soap, shampoo) are in the snapshot and are deliberately not imported.
      const name = String((e.product as { product_name_en?: unknown; product_name?: unknown }).product_name_en || (e.product as { product_name?: unknown }).product_name || "");
      expect(name, e.gtin).toBeTruthy();
      const notFood = categorise({ name, barcode: e.gtin });
      if (notFood && notFood.categoryId === null && notFood.reason === NOT_FOOD) expect(popularImport(e, NIGERIA_SNAPSHOT.fetchedAt), e.gtin).toBeNull();
      else expect(popularImport(e, NIGERIA_SNAPSHOT.fetchedAt)?.name, e.gtin).toBeTruthy();
    }
  });

  it("seeds both snapshots as unverified Open Food Facts products, once, curated names winning", async () => {
    const all = snapshotEntries();
    // Alcohol isn't kept in the catalogue.
    const usable = all.filter(({ e, fetchedAt }) => (popularImport(e, fetchedAt)?.categoryId ?? "alcohol") !== "alcohol");
    const added = await seedPopularProducts(h.db);
    expect(added).toBe(usable.length);
    expect(await seedPopularProducts(h.db)).toBe(0);
    const rows = await h.db.select().from(schema.products).where(eq(schema.products.source, "off"));
    expect(rows).toHaveLength(usable.length);
    expect(rows.some((r) => r.categoryId === "alcohol")).toBe(false);
    // A barcode in both snapshots keeps the curated (cleaner) name.
    const both = entries.find((e) => NIGERIA_SNAPSHOT.products.some((n) => n.gtin === e.gtin));
    if (both) {
      const [bv] = await h.db.select().from(schema.productVersions).where(eq(schema.productVersions.productId, `off-${both.gtin}`));
      expect(bv!.name).toBe(popularImport(both)!.name);
    }
    expect(rows.every((r) => r.status === "unverified" && r.currentVersionId && r.id === `off-${r.barcode}`)).toBe(true);
    const [v] = await h.db.select().from(schema.productVersions).where(eq(schema.productVersions.productId, rows[0]!.id));
    expect(v!.sourceRef).toMatch(/^https:\/\/world\.openfoodfacts\.org\/product\/\d+$/);
    expect(v!.notes.join(" ")).toContain("not yet checked by NutriLens");
  }, 60_000); // ~640 products into an embedded database
});
