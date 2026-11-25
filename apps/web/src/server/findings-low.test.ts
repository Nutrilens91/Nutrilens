import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, connect, eq, migrate, schema, sql, withSystem, type DbHandle } from "@nutrilens/db";
import type { Session } from "./session";

/** Findings F-05 (merge), F-06 (report photo retention) and F-07 (submission slots), against PGlite. */

process.env.JOBS_INLINE = "0";
const UPLOADS = mkdtempSync(join(tmpdir(), "nl-uploads-"));
process.env.UPLOAD_DIR = UPLOADS;

let h: DbHandle;
let admin: typeof import("./catalogue-admin");
let subs: typeof import("./submissions");
let png: Buffer;

const session = (userId: string, role: Session["role"] = "user"): Session => ({ sessionId: userId, userId, role, onboarded: true, mfaFresh: true });
const files = () => readdirSync(join(UPLOADS, "photos"), { withFileTypes: true }).filter((d) => d.isFile()).length;

async function person(email: string, role: Session["role"] = "user") {
  const [u] = await h.db.insert(schema.users).values({ email, role, onboardedAt: new Date(), ageConfirmedAt: new Date() }).returning();
  return session(u!.id, role);
}

beforeAll(async () => {
  h = await connect();
  await migrate(h.db);
  (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
  await (await import("./catalogue")).seedDemoCatalogue(h.db);
  admin = await import("./catalogue-admin");
  subs = await import("./submissions");
  const sharp = (await import("sharp")).default;
  png = await sharp({ create: { width: 400, height: 400, channels: 3, background: "#ffffff" } }).png().toBuffer();
}, 60_000);

afterAll(async () => {
  await h?.close();
  rmSync(UPLOADS, { recursive: true, force: true });
});

describe("F-05: merging products moves saved items and offers", () => {
  it("saved lists and offers follow the surviving product", async () => {
    const boss = await person("merge-admin@example.com", "admin");
    const a = await person("saved-one@example.com");
    const b = await person("saved-both@example.com");
    await h.db.execute(sql`INSERT INTO partners (id, name, website, disclosure) VALUES ('shop1', 'Shop 1', 'https://s1.example', 'Paid'), ('shop2', 'Shop 2', 'https://s2.example', 'Paid')`);
    await h.db.execute(sql`INSERT INTO offers (partner_id, product_id, price_kobo, url, as_of) VALUES
      ('shop1', 'noodlesB', 50000, 'https://s1.example/b', now()),
      ('shop2', 'noodlesB', 51000, 'https://s2.example/b', now()),
      ('shop2', 'noodles', 49000, 'https://s2.example/a', now())`);
    await withSystem(h.db, (tx) =>
      tx.insert(schema.savedProducts).values([
        { userId: a.userId, productId: "noodlesB" },
        { userId: b.userId, productId: "noodlesB" },
        { userId: b.userId, productId: "noodles" },
      ]),
    );

    const r = await admin.mergeProducts(boss, "noodlesB", "noodles");
    expect(r.ok).toBe(true);

    const saved = await withSystem(h.db, (tx) => tx.select().from(schema.savedProducts));
    expect(saved.filter((s) => s.productId === "noodlesB")).toEqual([]);
    expect(saved.filter((s) => s.productId === "noodles").map((s) => s.userId).sort()).toEqual([a.userId, b.userId].sort());

    const offers = await h.db.select().from(schema.offers);
    const live = offers.filter((o) => o.active).map((o) => `${o.partnerId}:${o.productId}`).sort();
    // shop1 moved; shop2 already had an offer on the survivor, so its duplicate was retired.
    expect(live).toEqual(["shop1:noodles", "shop2:noodles"]);
    expect(offers.find((o) => o.productId === "noodlesB")?.active).toBe(false);
  });
});

describe("F-07: a rejected upload doesn't use a day's submission slot", () => {
  it("only stored submissions count", async () => {
    const s = await person("submitter@example.com");
    const bad = await subs.createSubmission(s, { barcode: null, photos: [{ slot: "front", data: png }, { slot: "ingredients", data: Buffer.from("not an image") }, { slot: "nutrition", data: png }] });
    expect(bad).toMatchObject({ ok: false, code: "photo" });
    const counted = await h.db.select().from(schema.rateLimits).where(eq(schema.rateLimits.key, `submit:${s.userId}`));
    expect(counted).toEqual([]);

    const good = await subs.createSubmission(s, { barcode: null, photos: [{ slot: "front", data: png }, { slot: "ingredients", data: png }, { slot: "nutrition", data: png }] });
    expect(good.ok).toBe(true);
    const [row] = await h.db.select().from(schema.rateLimits).where(eq(schema.rateLimits.key, `submit:${s.userId}`));
    expect(row?.count).toBe(1);
  });
});

describe("F-06: report photos expire once the report is closed", () => {
  it("deletes the file and the row after the retention period, and keeps open reports' photos", async () => {
    const s = await person("reporter@example.com");
    const closed = await subs.createReport(s, { productId: "malt", kind: "label_differs", note: "", photo: png });
    const open = await subs.createReport(s, { productId: "maltB", kind: "label_differs", note: "", photo: png });
    expect(closed.ok && open.ok).toBe(true);
    if (!closed.ok || !open.ok) return;
    const old = new Date(Date.now() - 40 * 86_400_000);
    await withSystem(h.db, (tx) => tx.update(schema.reports).set({ status: "resolved", decidedAt: old }).where(eq(schema.reports.id, closed.id)));
    await withSystem(h.db, (tx) => tx.update(schema.reports).set({ createdAt: old }).where(eq(schema.reports.id, open.id)));
    const before = files();

    expect(await subs.deleteExpiredPhotos()).toBe(1);

    expect(files()).toBe(before - 1);
    const left = await withSystem(h.db, (tx) => tx.select().from(schema.photos).where(and(eq(schema.photos.userId, s.userId))));
    expect(left.map((p) => p.reportId)).toEqual([open.id]);
  });
});
