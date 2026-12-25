import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, migrate, type DbHandle } from "@nutrilens/db";
import { EVERYDAY_FOODS, isLine } from "@/lib/everyday-foods";
import { searchTerms } from "@/lib/search-terms";

/**
 * Nigerian food recognition (2026-12-24): spaghetti and macaroni weren't recognised in testing.
 * Search by the name of a kind of food, everyday names, and the everyday-foods checklist.
 */

describe("everyday names people search by", () => {
  it("each also searches the name on the pack", () => {
    expect(searchTerms("yogurt")).toContain("yoghurt");
    expect(searchTerms("coke")).toContain("coca cola");
    expect(searchTerms("peak tin milk")).toContain("peak evaporated milk");
    expect(searchTerms("pure water")).toContain("table water");
    expect(searchTerms("poundo")).toContain("pounded yam");
    expect(searchTerms("ogi")).toContain("pap");
    expect(searchTerms("spag")).toContain("spaghetti");
  });
  it("only as whole words", () => {
    expect(searchTerms("cokey")).toEqual(["cokey"]);
    expect(searchTerms("spaghetti")).toEqual(["spaghetti"]);
  });
});

describe("the everyday-foods checklist", () => {
  const line = (name: string) => {
    const found = EVERYDAY_FOODS.flatMap((g) => g.lines).find((l) => l.name === name);
    if (!found) throw new Error(`no line ${name}`);
    return found;
  };
  it("names each line once", () => {
    const names = EVERYDAY_FOODS.flatMap((g) => g.lines.map((l) => l.name));
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain("Golden Penny Macaroni");
    expect(names).toContain("Dangote Spaghetti");
  });
  it("matches a product by its brand and name together, as whole words", () => {
    expect(isLine(line("Golden Penny Spaghetti"), "Golden Penny", "Spaghetti")).toBe(true);
    expect(isLine(line("Golden Penny Spaghetti"), "", "GOLDEN PENNY SPAGHETTI 500G")).toBe(true);
    expect(isLine(line("Golden Penny Macaroni"), "Golden Penny", "Spaghetti")).toBe(false);
    expect(isLine(line("Dangote Spaghetti"), "Golden Penny", "Spaghetti")).toBe(false);
    // "Milo" isn't in "Kamilo".
    expect(isLine(line("Milo"), "Nestlé", "Milo Energy Food Drink")).toBe(true);
    expect(isLine(line("Milo"), "", "Kamilo sweets")).toBe(false);
  });
  it("takes either spelling", () => {
    expect(isLine(line("Devon King's Oil"), "Devon King's", "Vegetable Oil")).toBe(true);
    expect(isLine(line("Devon King's Oil"), "Kings", "Pure Vegetable Oil")).toBe(true);
    expect(isLine(line("Derica Tomato Paste"), "De Rica", "Tomato Mix Paste")).toBe(true);
    expect(isLine(line("7Up"), "7UP", "7Up Free")).toBe(true);
    expect(isLine(line("Coca-Cola"), "Coca-Cola", "Original Taste")).toBe(true);
  });
});

describe("search by the name of a kind of food, against the real snapshot catalogue", () => {
  let h: DbHandle;
  let catalogue: typeof import("./catalogue");

  beforeAll(async () => {
    h = await connect();
    await migrate(h.db);
    (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
    await (await import("./popular-seed")).seedPopularProducts(h.db);
    catalogue = await import("./catalogue");
  }, 180_000);

  afterAll(async () => {
    await h?.close();
  });

  it("the name rules say what kind of food a search names", () => {
    expect(catalogue.kindOfFood("macaroni")).toBe("pasta");
    expect(catalogue.kindOfFood("dangote spaghetti")).toBe("pasta");
    expect(catalogue.kindOfFood("sardines")).toBe("canned-fish");
    expect(catalogue.kindOfFood("zzbrand")).toBeNull();
    // Recognised, but not something NutriLens files.
    expect(catalogue.kindOfFood("ice cream")).toBeNull();
  });

  it("'spaghetti' finds the Nigerian spaghetti by name", async () => {
    const r = await catalogue.searchProducts("spaghetti", undefined, 20, { related: true });
    expect(r.related).toBeUndefined();
    expect(r.fuzzy).toBe(false);
    expect(r.products.some((p) => /spaghetti/i.test(p.storedName ?? p.name) && /golden penny/i.test(p.brand))).toBe(true);
  });

  it("a pasta we don't have shows the other pasta, said to be other products", async () => {
    // A brand nobody sells: no name matches, exactly or nearly.
    const r = await catalogue.searchProducts("zzbrand macaroni", undefined, 20, { related: true });
    expect(r.related).toEqual({ categoryId: "pasta", categoryName: "Pasta and spaghetti" });
    expect(r.fuzzy).toBe(false);
    expect(r.products.length).toBeGreaterThan(0);
    for (const p of r.products) {
      expect(p.categoryId).toBe("pasta");
      expect(p.soldInNigeria).toBe(true);
    }
  });

  it("only on the search pages: a caller looking for the same product gets nothing", async () => {
    const r = await catalogue.searchProducts("zzbrand macaroni");
    expect(r.products).toEqual([]);
    expect(r.related).toBeUndefined();
  });

  it("a search that names no kind of food, or has a category filter, stays empty", async () => {
    expect((await catalogue.searchProducts("zzbrand qqword", undefined, 20, { related: true })).products).toEqual([]);
    const filtered = await catalogue.searchProducts("zzbrand macaroni", "rice", 20, { related: true });
    expect(filtered.products).toEqual([]);
    expect(filtered.related).toBeUndefined();
  });

  it("the coverage report counts each everyday line", async () => {
    const { coverageReport } = await import("./coverage");
    const r = await coverageReport();
    const lines = r.everyday.flatMap((g) => g.lines);
    expect(lines.length).toBe(EVERYDAY_FOODS.flatMap((g) => g.lines).length);
    expect(lines.find((l) => l.name === "Golden Penny Spaghetti")?.products).toBeGreaterThan(0);
    // It assesses every product in the snapshot: seconds, more so with the whole suite running.
  }, 30_000);
});
