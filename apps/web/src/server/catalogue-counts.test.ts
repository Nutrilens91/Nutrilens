import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, eq, migrate, schema, sql, type DbHandle } from "@nutrilens/db";
import { catalogueTrust, countTrust, isAutoCheckedNote, tallyCatalogue, type CountRow } from "./catalogue-counts";
import { evaluateGates, simpleAuthFromEnv } from "./launch-gates-core";
import { mapOffProduct } from "./off-map";

/**
 * Admin audit 2026-11-28, item 1: one definition of each catalogue figure, the same on the
 * dashboard, Verify, Coverage, Launch gates and Products, before and after migration 0020 moves
 * bulk-verified records back to unverified.
 */

describe("the trust rule the counts use", () => {
  it("only a verified record without a bulk or automatic note is pack-checked", () => {
    expect(catalogueTrust({ status: "verified", source: "off", reviewNote: null })).toBe("pack_checked");
    expect(catalogueTrust({ status: "verified", source: "nutrilens", reviewNote: "Checked against a pack bought in Lagos" })).toBe("pack_checked");
    expect(catalogueTrust({ status: "verified", source: "off", reviewNote: "Bulk-verified from Open Food Facts data" })).toBe("auto_checked");
    expect(catalogueTrust({ status: "verified", source: "off", reviewNote: "AUTO-CHECKED import" })).toBe("auto_checked");
  });

  it("a bulk-verified note is auto-checked whatever the status (after migration 0020)", () => {
    expect(catalogueTrust({ status: "unverified", source: "off", reviewNote: "Bulk-verified from Open Food Facts data" })).toBe("auto_checked");
    expect(catalogueTrust({ status: "unverified", source: "foodinfo", reviewNote: null })).toBe("auto_checked");
    expect(catalogueTrust({ status: "unverified", source: "off", reviewNote: null })).toBe("community");
    expect(isAutoCheckedNote("Note: Bulk-verified")).toBe(false);
    // What refresh-verify-off.ts writes from now on.
    expect(catalogueTrust({ status: "unverified", source: "off", reviewNote: "Auto-checked in bulk from Open Food Facts data" })).toBe("auto_checked");
  });

  it("tallies every figure from one pass, and the trust levels add up to the live total", () => {
    const row = (o: Partial<CountRow>): CountRow => ({ status: "unverified", source: "off", reviewNote: null, soldInNigeria: false, shownInSearch: false, underReview: false, ...o });
    const c = tallyCatalogue(
      [
        row({ status: "verified", soldInNigeria: true, shownInSearch: true }),
        row({ status: "verified", reviewNote: "Bulk-verified", soldInNigeria: true }),
        row({ reviewNote: "Bulk-verified" }),
        row({ source: "foodinfo", underReview: true }),
        row({}),
      ],
      { rejected: 7, pending: 2 },
    );
    expect(c).toEqual({ live: 5, soldInNigeria: 2, shownInSearch: 1, packChecked: 1, autoChecked: 3, community: 1, notYetChecked: 4, underReview: 1, rejected: 7, pending: 2 });
    expect(c.packChecked + c.autoChecked + c.community).toBe(c.live);
  });
});

describe("against a real (embedded) database", () => {
  let h: DbHandle;
  let counts: typeof import("./catalogue-counts");
  let admin: typeof import("./catalogue-admin");

  async function add(gtin: string, name: string, nutriments: Record<string, number> = {}) {
    const imp = mapOffProduct(gtin, {
      status: 1,
      product: {
        product_name: name,
        brands: "Indomie",
        countries_tags: ["en:nigeria"],
        categories_tags: ["en:biscuits"],
        product_quantity: 100,
        product_quantity_unit: "g",
        ingredients_text: "Wheat flour, sugar, palm oil, salt",
        nutriments: { "energy-kcal_100g": 450, fat_100g: 20, "saturated-fat_100g": 8, sugars_100g: 20, salt_100g: 0.8, carbohydrates_100g: 60, ...nutriments },
      },
    });
    await (await import("./external-import")).storeExternalProduct(h.db, imp!, "off");
    return `off-${gtin}`;
  }
  const set = (id: string, values: Partial<typeof schema.products.$inferInsert>) => h.db.update(schema.products).set(values).where(eq(schema.products.id, id));
  // Versions are immutable (the guard trigger): set the note as a bulk job or migration left it.
  const note = async (id: string, reviewNote: string) => {
    await h.db.execute(sql`ALTER TABLE product_versions DISABLE TRIGGER product_versions_guard`);
    await h.db.execute(sql`UPDATE product_versions SET review_note = ${reviewNote} WHERE id = (SELECT current_version_id FROM products WHERE id = ${id})`);
    await h.db.execute(sql`ALTER TABLE product_versions ENABLE TRIGGER product_versions_guard`);
  };

  beforeAll(async () => {
    process.env.JOBS_INLINE = "0";
    h = await connect();
    await migrate(h.db);
    (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
    counts = await import("./catalogue-counts");
    admin = await import("./catalogue-admin");
    const community = await add("6150000000017", "Biscuit One");
    const packChecked = await add("6150000000024", "Biscuit Two");
    const bulkVerified = await add("6150000000031", "Biscuit Three");
    const bulkReset = await add("6150000000048", "Biscuit Four");
    const autoChecked = await add("6150000000055", "Biscuit Five");
    const foodinfo = await add("6150000000062", "Biscuit Six");
    const rejected = await add("6150000000079", "Biscuit Seven");
    const pending = await add("6150000000086", "Biscuit Eight");
    const merged = await add("6150000000093", "Biscuit Nine");
    void community;
    await set(packChecked, { status: "verified" });
    await set(bulkVerified, { status: "verified" });
    await note(bulkVerified, "Bulk-verified from Open Food Facts data (refresh-verify-off)");
    // After migration 0020: back to unverified, the note kept.
    await note(bulkReset, "Bulk-verified from Open Food Facts data (refresh-verify-off)");
    await set(autoChecked, { status: "verified" });
    await note(autoChecked, "Auto-checked in bulk");
    await set(foodinfo, { source: "foodinfo" });
    await set(rejected, { status: "rejected" });
    await set(pending, { status: "pending" });
    await set(merged, { status: "verified", mergedIntoId: packChecked });
  }, 60_000);
  afterAll(async () => {
    await h.close();
  });

  it("defines each figure once, the same in SQL and in the full loader", async () => {
    const c = await counts.catalogueCounts();
    expect(c).toMatchObject({ live: 6, packChecked: 1, autoChecked: 4, community: 1, notYetChecked: 5, rejected: 1, pending: 1 });
    expect(c.soldInNigeria).toBe(6);
    expect(await countTrust(h.db, true)).toEqual({ live: 6, packChecked: 1, autoChecked: 4, community: 1 });
  });

  it("the launch gate counts only pack-checked products", async () => {
    const gate = (await evaluateGates(h.db)).gates.find((g) => g.id === "verified_skus")!;
    expect(gate.value).toBe("1 checked against the pack");
  });

  it("the email-verification gate fails while direct sign-up (SIMPLE_AUTH) is on", async () => {
    const gate = async (simpleAuth?: boolean) => (await evaluateGates(h.db, new Date(), simpleAuth === undefined ? {} : { simpleAuth })).gates.find((g) => g.id === "email_verification")!;
    const on = await gate(true);
    expect(on.status).toBe("not_met");
    expect(on.evidence).toBe(
      "Direct sign-up creates accounts without confirming the email. Set RESEND_API_KEY and EMAIL_FROM (and remove SIMPLE_AUTH=1 if set) to switch to confirm-by-email.",
    );
    expect((await gate(false)).status).toBe("met");
    // Without the app's config (the CLI), SIMPLE_AUTH is read as config.ts reads it.
    expect(simpleAuthFromEnv({})).toBe(true);
    expect(simpleAuthFromEnv({ SIMPLE_AUTH: "1" })).toBe(true);
    expect(simpleAuthFromEnv({ SIMPLE_AUTH: "0" })).toBe(false);
    // A Resend key switches confirm-by-email on by itself; SIMPLE_AUTH=1 still forces direct sign-up.
    expect(simpleAuthFromEnv({ RESEND_API_KEY: "re_test" })).toBe(false);
    expect(simpleAuthFromEnv({ RESEND_API_KEY: "re_test", SIMPLE_AUTH: "1" })).toBe(true);
    const was = process.env.SIMPLE_AUTH;
    try {
      process.env.SIMPLE_AUTH = "0";
      expect((await gate()).status).toBe("met");
    } finally {
      if (was === undefined) delete process.env.SIMPLE_AUTH;
      else process.env.SIMPLE_AUTH = was;
    }
  });

  it("the verification queue lists exactly the products not yet checked", async () => {
    const c = await counts.catalogueCounts();
    const q = await admin.verificationQueue({ limit: 100 });
    expect(q.total).toBe(c.notYetChecked);
    expect(q.items.map((i) => i.id)).not.toContain("off-6150000000024");
  });

  it("the Products filters show what their figure counts, and default to live products", async () => {
    const c = await counts.catalogueCounts();
    const ids = async (f: Parameters<typeof admin.adminListProductsFiltered>[1]) => (await admin.adminListProductsFiltered("", f)).rows.map((r) => r.p.id).sort();
    expect((await admin.adminListProductsFiltered("", admin.parseProductFilter(undefined))).total).toBe(c.live);
    expect(admin.parseProductFilter("bogus")).toBe("live");
    expect(await ids("verified")).toEqual(["off-6150000000024"]);
    expect((await ids("unverified")).length).toBe(c.notYetChecked);
    expect(await ids("rejected")).toEqual(["off-6150000000079"]);
    expect(await ids("pending")).toEqual(["off-6150000000086"]);
    expect((await ids("live")).includes("off-6150000000079")).toBe(false);
    expect((await admin.adminListProductsFiltered("", "under_review")).total).toBe(c.underReview);
  });

  it("data under review: impossible values are counted and filtered", async () => {
    const before = (await counts.catalogueCounts()).underReview;
    // Sugar above carbohydrate can't be right.
    const odd = await add("6150000000109", "Biscuit Ten", { sugars_100g: 70, carbohydrates_100g: 10 });
    const after = await counts.catalogueCounts();
    expect(after.underReview).toBe(before + 1);
    expect((await admin.adminListProductsFiltered("", "under_review")).rows.map((r) => r.p.id)).toContain(odd);
  });
});
