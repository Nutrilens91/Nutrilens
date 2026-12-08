import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, eq, migrate, schema, type DbHandle } from "@nutrilens/db";
import type { CatalogueProduct } from "@/lib/catalogue-types";

/**
 * Task list after Retest 4 (2026-11-27), section B: search by barcode (B2 to B6, tested as B7),
 * and C5, C6 against the real snapshot catalogue.
 */

const SWAN = "6151100025517";

describe("against the real snapshot catalogue", () => {
  let h: DbHandle;
  let catalogue: typeof import("./catalogue");
  let config: typeof import("./config").config;
  let all: CatalogueProduct[];

  beforeAll(async () => {
    h = await connect();
    await migrate(h.db);
    (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
    const seed = await import("./popular-seed");
    await seed.seedPopularProducts(h.db);
    catalogue = await import("./catalogue");
    config = (await import("./config")).config;
    all = (await catalogue.searchProducts("", undefined, 2000, { includeForeign: true })).products;
  }, 180_000);

  afterAll(async () => {
    await h?.close();
  });

  const ids = (r: { products: CatalogueProduct[] }) => r.products.map((p) => p.barcode);

  describe("B2: every common form of a full barcode", () => {
    it("EAN-13, with spaces or dashes, finds the same product", async () => {
      for (const q of [SWAN, "6 151100 025517", "6151100-025517", " 6151-1000-25517 "]) {
        const r = await catalogue.searchProducts(q);
        expect(ids(r), q).toEqual([SWAN]);
        expect(r.products[0]?.name, q).toMatch(/swan/i);
        expect(r.barcode, q).toBeUndefined();
      }
    });

    it("a 12-digit UPC-A finds the product stored as EAN-13 with a leading 0", async () => {
      const upc = all.find((p) => p.barcode?.length === 13 && p.barcode.startsWith("0"));
      expect(upc, "the snapshot should hold a UPC-A product").toBeTruthy();
      const r = await catalogue.searchProducts(upc!.barcode!.slice(1));
      expect(ids(r)).toContain(upc!.barcode);
    });

    it("EAN-8 finds the product", async () => {
      const ean8 = all.find((p) => p.barcode?.length === 8);
      expect(ean8, "the snapshot should hold an EAN-8 product").toBeTruthy();
      expect(ids(await catalogue.searchProducts(ean8!.barcode!))).toContain(ean8!.barcode);
    });
  });

  describe("B3: the end of a barcode", () => {
    it("'025517' finds Swan Water, listed as 'Barcode ends in'", async () => {
      const r = await catalogue.searchProducts("025517");
      expect(ids(r)).toContain(SWAN);
      expect(r.barcode).toEqual({ kind: "suffix", digits: "025517" });
      for (const p of r.products) expect(p.barcode?.endsWith("025517")).toBe(true);
    });

    it("fewer than 6 digits isn't a barcode search", async () => {
      expect(catalogue.barcodeDigits("25517")).toBeNull();
      expect(catalogue.barcodeDigits("6 151100 025517")).toBe(SWAN);
      expect(catalogue.barcodeDigits("Swan 75")).toBeNull();
      expect((await catalogue.searchProducts("25517")).barcode).toBeUndefined();
    });
  });

  describe("B4: a full barcode with no match", () => {
    it("a wrong check digit says one digit is probably mistyped", async () => {
      const r = await catalogue.searchProducts("6159999999991");
      expect(r.products).toEqual([]);
      expect(r.barcode).toEqual({ kind: "mistyped", digits: "6159999999991" });
    });

    it("a valid one is looked up outside when allowed, then offers Add this product", async () => {
      const was = config.off.enabled;
      (config.off as { enabled: boolean }).enabled = false;
      let asked = 0;
      try {
        const r = await catalogue.searchProducts("6150000000006", undefined, 20, {
          lookupOutside: async () => {
            asked++;
            return true;
          },
        });
        expect(asked).toBe(1);
        expect(r.products).toEqual([]);
        expect(r.barcode).toEqual({ kind: "missing", gtin: "6150000000006", removed: false });
        // The miss is noted for the team, as a scan's is.
        const [miss] = await h.db.select().from(schema.lookupMisses).where(eq(schema.lookupMisses.barcode, "6150000000006"));
        expect(miss).toBeTruthy();
      } finally {
        (config.off as { enabled: boolean }).enabled = was;
      }
    });

    it("without the rate limit's go-ahead it isn't looked up, and still offers Add this product", async () => {
      const r = await catalogue.searchProducts("6150000000013", undefined, 20, { lookupOutside: async () => false });
      expect(r.barcode).toEqual({ kind: "missing", gtin: "6150000000013", removed: false });
    });

    it("barcode searches don't also search Open Food Facts by name", async () => {
      const { offSearchWanted } = await import("./off-search");
      expect(offSearchWanted("6150000000006", undefined, 0)).toBe(false);
      expect(offSearchWanted("6 151100 025517", undefined, 0)).toBe(false);
    });
  });

  describe("B5: a barcode removed in the clean-up", () => {
    it("search and scan both say NutriLens can't check it", async () => {
      const gtin = "6150000000020";
      await h.db.insert(schema.removedProducts).values({ productId: `off-${gtin}`, barcode: gtin, reason: "no_ingredients" });
      const r = await catalogue.searchProducts(gtin, undefined, 20, { lookupOutside: async () => true });
      expect(r.barcode).toEqual({ kind: "missing", gtin, removed: true });
      expect(await catalogue.barcodeRemoved(gtin)).toBe(true);
      expect(await catalogue.lookupBarcode(gtin)).toBeNull();
      expect(await catalogue.barcodeRemoved(SWAN)).toBe(false);
    });
  });

  describe("B6: Compare", () => {
    it("typing a barcode in Compare's box finds the product (same search, no options)", async () => {
      expect(ids(await catalogue.searchProducts(SWAN))).toEqual([SWAN]);
      expect(ids(await catalogue.searchProducts("025517"))).toContain(SWAN);
    });
  });

  describe("B1: every search box says barcodes work", () => {
    it("guest Browse, signed-in Search, the header search and Compare", () => {
      const root = join(__dirname, "..");
      // The header search lives in components/app-header.tsx since the UX audit of 2026-11-28.
      for (const f of ["components/search-form.tsx", "components/app-header.tsx", "app/(public)/compare/page.tsx", "app/(private)/home/page.tsx"])
        expect(readFileSync(join(root, f), "utf8"), f).toContain('placeholder="Name, brand or barcode"');
    });
  });

  describe("C5, C6", () => {
    it("Pocari Sweat (a lone community 'Nigeria' tag) is hidden by default", async () => {
      const pocari = all.find((p) => /pocari/i.test(p.name));
      expect(pocari, "Pocari Sweat should be in the snapshot").toBeTruthy();
      expect(pocari!.soldInNigeria).toBe(false);
      expect((await catalogue.searchProducts("pocari sweat")).products.some((p) => /pocari/i.test(p.name))).toBe(false);
    });

    it("Mirinda Pineapple's brand is PepsiCo, not the shop", async () => {
      const mirinda = all.find((p) => /mirinda pineapple/i.test(`${p.storedName ?? ""} ${p.name}`));
      expect(mirinda, "Mirinda Pineapple should be in the snapshot").toBeTruthy();
      expect(mirinda!.brand).toBe("PepsiCo");
    });
  });
});
