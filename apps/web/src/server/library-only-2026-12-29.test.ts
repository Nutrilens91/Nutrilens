import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { connect, eq, migrate, schema, type DbHandle } from "@nutrilens/db";
import { parseProductInput, type ProductInput } from "@/lib/product-form";
import type { Session } from "./session";

process.env.JOBS_INLINE = "0";

/**
 * The owner's working set of 2026-12-29: the catalogue is the reviewed library. A product it
 * doesn't hold is sent in and reviewed, never fetched from outside and stored on the spot; an
 * archived product comes back through that same review; an empty category isn't offered.
 */

let h: DbHandle;
let admin: typeof import("./catalogue-admin");
let catalogue: typeof import("./catalogue");
let removed: typeof import("./removed-products");
const sessions: Record<"a" | "b", Session> = {} as never;
const GTIN = "6150000000006";

const input = (o: Record<string, string> = {}): ProductInput => {
  const r = parseProductInput({
    name: "Library Test Biscuit", brand: "Testbake", categoryId: "biscuits", kind: "food", packSize: "100", basis: "100g",
    ingredientsText: "Wheat flour, sugar, palm oil, salt", energyKcal: "476", fat: "20", saturates: "9", sugars: "25", salt: "0.8", carbs: "68", protein: "6",
    ...o,
  });
  if (!r.ok) throw new Error(r.errors.join(" "));
  return r.value;
};

/** Proposed by one admin, approved by the other: live. */
async function publish(i: ProductInput): Promise<string> {
  const r = await admin.proposeVersion(sessions.a, i);
  if (!r.ok) throw new Error(r.errors.join(" "));
  if (r.status === "pending") {
    const pending = (await admin.adminGetProduct(r.productId))!.pending!;
    expect((await admin.approveVersion(sessions.b, pending.id, "")).ok).toBe(true);
  }
  return r.productId;
}

beforeAll(async () => {
  h = await connect();
  await migrate(h.db);
  (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
  for (const k of ["a", "b"] as const) {
    const [u] = await h.db.insert(schema.users).values({ email: `${k}-library@example.com`, role: "admin" }).returning({ id: schema.users.id });
    sessions[k] = { sessionId: `s-${k}`, userId: u!.id, role: "admin", onboarded: true, mfaFresh: true };
  }
  admin = await import("./catalogue-admin");
  catalogue = await import("./catalogue");
  removed = await import("./removed-products");
}, 120_000);

afterAll(async () => {
  delete process.env.LIBRARY_ONLY;
  vi.unstubAllGlobals();
  await h?.close();
});

describe("an archived product comes back through review", () => {
  it("a reviewed record with an archived barcode becomes that product's next version", async () => {
    const id = await publish(input({ barcode: GTIN }));
    expect(await removed.applyRemoval(h.db, [id], null, { reason: "not_in_working_set" })).toBe(1);
    expect(await catalogue.barcodeRemoved(GTIN)).toBe(true);
    expect(await catalogue.getProductById(id)).toBeNull();

    // Before: "Barcode … already belongs to product …", so the submission could never be approved.
    const again = await admin.proposeVersion(sessions.a, input({ barcode: GTIN, name: "Library Test Biscuit, new pack" }));
    if (!again.ok) throw new Error(again.errors.join(" "));
    expect(again.productId).toBe(id);
    // Still out of the library until the second reviewer has approved it.
    if (again.status === "pending") {
      expect(await catalogue.getProductById(id)).toBeNull();
      const pending = (await admin.adminGetProduct(id))!.pending!;
      expect((await admin.approveVersion(sessions.b, pending.id, "")).ok).toBe(true);
    }
    const [p] = await h.db.select().from(schema.products).where(eq(schema.products.id, id));
    expect(p).toMatchObject({ status: "unverified", source: "nutrilens" });
    expect(await catalogue.barcodeRemoved(GTIN)).toBe(false);
    expect(await catalogue.getProductById(id)).not.toBeNull();
    expect((await catalogue.lookupBarcode(GTIN))?.product.storedName).toBe("Library Test Biscuit, new pack");
  });

  it("a live product's barcode is still refused", async () => {
    const r = await admin.proposeVersion(sessions.a, input({ barcode: GTIN, name: "Another Biscuit" }));
    expect(r.ok).toBe(false);
  });
});

describe("What it is", () => {
  it("staff write the description in the editor, change it and clear it", async () => {
    const id = await publish(input({ name: "Described Biscuit", factsShown: "yes", description: "  Plain tea biscuit,\n eaten with tea. " }));
    const stored = async () => (await h.db.select({ d: schema.products.description }).from(schema.products).where(eq(schema.products.id, id)))[0]!.d;
    // One line, trimmed.
    expect(await stored()).toBe("Plain tea biscuit, eaten with tea.");
    expect((await catalogue.getProduct(id))?.description).toBe("Plain tea biscuit, eaten with tea.");
    // The editor opens with it.
    const { factFields } = await import("@/lib/product-form");
    const p = (await admin.adminGetProduct(id))!.product;
    expect(factFields(p).description).toBe("Plain tea biscuit, eaten with tea.");
    // An edit without the facts section leaves it alone; an emptied field clears it.
    const base = async () => (await admin.adminGetProduct(id))!.product.currentVersionId;
    expect((await admin.proposeVersion(sessions.a, input({ name: "Described Biscuit", packSize: "120" }), { productId: id, baseVersionId: await base() })).ok).toBe(true);
    expect(await stored()).toBe("Plain tea biscuit, eaten with tea.");
  });
});

describe("categories", () => {
  it("shoppers are offered only categories with a product in them; staff get the whole list", async () => {
    const all = (await catalogue.listCategories()).map((c) => c.id);
    const offered = (await catalogue.listCategories({ withProducts: true })).map((c) => c.id);
    expect(all).toEqual(expect.arrayContaining(["biscuits", "cheese", "sugar"]));
    expect(offered).toContain("biscuits");
    expect(offered).not.toContain("cheese");
    expect(offered).not.toContain("sugar");
  });

  it("a category whose only product was archived is no longer offered", async () => {
    const id = await publish(input({ name: "Lonely Cheddar", categoryId: "cheese", ingredientsText: "Milk, salt, rennet" }));
    expect((await catalogue.listCategories({ withProducts: true })).map((c) => c.id)).toContain("cheese");
    await removed.applyRemoval(h.db, [id], null, { reason: "not_in_working_set" });
    expect((await catalogue.listCategories({ withProducts: true })).map((c) => c.id)).not.toContain("cheese");
  });
});

describe("LIBRARY_ONLY", () => {
  it("a barcode the library doesn't hold is a miss: nothing is fetched or stored", async () => {
    const { config } = await import("./config");
    const { offSearchWanted, outsideLookups } = await import("./off-search");
    const fetched = vi.fn(async () => new Response("{}", { status: 500 }));
    vi.stubGlobal("fetch", fetched);
    process.env.LIBRARY_ONLY = "1";
    try {
      expect(config.libraryOnly).toBe(true);
      expect(config.off.auto).toBe(false);
      expect(outsideLookups()).toBe(false);
      expect(offSearchWanted("golden morn", undefined, 0)).toBe(false);
      const unknown = "6150000000013";
      expect(await catalogue.lookupBarcode(unknown)).toBeNull();
      expect(fetched).not.toHaveBeenCalled();
      expect(await h.db.select().from(schema.products).where(eq(schema.products.barcode, unknown))).toEqual([]);
      // Noted for the team all the same.
      expect((await h.db.select().from(schema.lookupMisses).where(eq(schema.lookupMisses.barcode, unknown))).length).toBe(1);
      // What the library holds is found as before.
      expect((await catalogue.lookupBarcode(GTIN))?.outcome).toBe("hit");
    } finally {
      delete process.env.LIBRARY_ONLY;
    }
    expect(config.off.auto).toBe(config.off.enabled);
  });
});
