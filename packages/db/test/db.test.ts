import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ALL_TABLES, connect, eq, migrate, MIGRATIONS, schema, sql, withStaff, withSystem, withUser, type DbHandle } from "../src";
import { splitSql } from "../src/client";

/** Drizzle wraps driver errors; assert on the database's own message. */
async function rejectsWith(p: Promise<unknown>, re: RegExp) {
  try {
    await p;
  } catch (e) {
    const msg = String((e as { cause?: { message?: string } }).cause?.message ?? (e as Error).message);
    expect(msg).toMatch(re);
    return;
  }
  throw new Error("expected rejection");
}

let h: DbHandle;
let a: string;
let b: string;

beforeAll(async () => {
  h = await connect();
  await migrate(h.db);
  const [ua] = await h.db.insert(schema.users).values({ email: "a@example.com" }).returning();
  const [ub] = await h.db.insert(schema.users).values({ email: "b@example.com" }).returning();
  a = ua!.id;
  b = ub!.id;
  await h.db.insert(schema.scans).values([
    { userId: a, productId: "noodles" },
    { userId: b, productId: "malt" },
  ]);
}, 30_000);

afterAll(async () => h?.close());

describe("migrations", () => {
  it("create every table and are idempotent", async () => {
    const rows = (await h.db.execute(sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)) as unknown as { rows: { tablename: string }[] };
    const names = rows.rows.map((r) => r.tablename);
    for (const t of ALL_TABLES) expect(names).toContain(t);
    expect(await migrate(h.db)).toEqual([]);
  });

  it("enforce lower-case emails and at least one identifier", async () => {
    await expect(h.db.insert(schema.users).values({ email: "Mixed@Example.com" })).rejects.toThrow();
    await expect(h.db.insert(schema.users).values({})).rejects.toThrow();
  });
});

describe("0030_fresh_start", () => {
  it("empties History and takes alcohol out, and touches nothing else", async () => {
    const own = await connect();
    try {
      await migrate(own.db);
      const [u] = await own.db.insert(schema.users).values({ email: "c@example.com" }).returning();
      const userId = u!.id;
      await own.db.insert(schema.products).values([
        { id: "beer", barcode: "6150000009991", categoryId: "alcohol", status: "unverified" },
        { id: "malt", barcode: "6150000009984", categoryId: "malt-drinks", status: "unverified" },
      ]);
      await withSystem(own.db, async (tx) => {
        const [scan] = await tx.insert(schema.scans).values({ userId, productId: "malt" }).returning();
        await tx.insert(schema.consumptionLogs).values({ userId, productId: "malt", scanId: scan!.id, quantity: 100 });
        await tx.insert(schema.savedProducts).values({ userId, productId: "malt" });
      });
      const m = MIGRATIONS.find((x) => x.name === "0030_fresh_start")!;
      await own.db.transaction(async (tx) => {
        for (const stmt of splitSql(m.sql)) await tx.execute(sql.raw(stmt));
      });
      await withSystem(own.db, async (tx) => {
        expect(await tx.select().from(schema.scans)).toEqual([]);
        expect((await tx.select().from(schema.consumptionLogs)).map((l) => [l.productId, l.scanId])).toEqual([["malt", null]]);
        expect(await tx.select().from(schema.savedProducts)).toHaveLength(1);
      });
      const left = await own.db.select().from(schema.products);
      expect(Object.fromEntries(left.map((p) => [p.id, p.status]))).toEqual({ beer: "rejected", malt: "unverified" });
      expect((await own.db.select().from(schema.removedProducts)).map((r) => [r.barcode, r.reason])).toEqual([["6150000009991", "alcohol"]]);
    } finally {
      await own.close();
    }
  }, 60_000);
});

describe("row-level security (W9 second layer)", () => {
  it("only shows the scoped user's rows", async () => {
    const mine = await withUser(h.db, a, (tx) => tx.select().from(schema.scans));
    expect(mine.map((s) => s.productId)).toEqual(["noodles"]);
    // Even an explicit filter for someone else returns nothing.
    const theirs = await withUser(h.db, a, (tx) => tx.select().from(schema.scans).where(eq(schema.scans.userId, b)));
    expect(theirs).toEqual([]);
  });

  it("blocks writing rows for another user", async () => {
    await expect(withUser(h.db, a, (tx) => tx.insert(schema.scans).values({ userId: b, productId: "x" }))).rejects.toThrow();
  });

  it("blocks updates and deletes of other users' rows (silently: 0 rows)", async () => {
    const del = await withUser(h.db, a, (tx) => tx.delete(schema.scans).where(eq(schema.scans.userId, b)).returning());
    expect(del).toEqual([]);
    const still = await withUser(h.db, b, (tx) => tx.select().from(schema.scans));
    expect(still).toHaveLength(1);
  });

  it("sees nothing without a user id", async () => {
    const none = await h.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL ROLE nutrilens_app`);
      return tx.select().from(schema.scans);
    });
    expect(none).toEqual([]);
  });

  it("can't read accounts or sessions tables at all", async () => {
    await rejectsWith(withUser(h.db, a, (tx) => tx.select().from(schema.users)), /permission denied/);
  });

  it("rejects malformed user ids", async () => {
    await expect(withUser(h.db, "' OR 1=1 --", async () => 1)).rejects.toThrow(/invalid user id/);
  });
});

describe("audit log (S6)", () => {
  it("is append-only", async () => {
    await h.db.insert(schema.auditLog).values({ action: "test", target: "x" });
    await rejectsWith(h.db.update(schema.auditLog).set({ action: "changed" }), /append-only/);
    await rejectsWith(h.db.delete(schema.auditLog), /append-only/);
    await rejectsWith(h.db.execute(sql`TRUNCATE audit_log`), /append-only/);
  });
});

describe("catalogue (Phase 3)", () => {
  const base = {
    categoryId: "test-snacks",
    kind: "food" as const,
    name: "Plantain Chips",
    brand: "Demo",
    labelBasis: "100g" as const,
    completeness: 6,
    source: "nutrilens" as const,
  };

  beforeAll(async () => {
    await h.db.insert(schema.categories).values({ id: "test-snacks", name: "Test snacks", kind: "food" });
    await h.db.insert(schema.products).values({ id: "chips", categoryId: "test-snacks", barcode: "5000159484695", searchText: "plantain chips demo" });
  });

  it("versions are immutable and can't be deleted (A3)", async () => {
    const [v] = await h.db.insert(schema.productVersions).values({ ...base, productId: "chips", versionNo: 1, status: "live", needsSecondReview: false }).returning();
    await rejectsWith(h.db.update(schema.productVersions).set({ name: "Changed" }).where(eq(schema.productVersions.id, v!.id)), /immutable/);
    await rejectsWith(h.db.delete(schema.productVersions).where(eq(schema.productVersions.id, v!.id)), /immutable/);
    await rejectsWith(h.db.update(schema.productVersions).set({ status: "pending" }).where(eq(schema.productVersions.id, v!.id)), /invalid status/);
    await h.db.update(schema.productVersions).set({ status: "superseded" }).where(eq(schema.productVersions.id, v!.id));
  });

  it("enforces four-eyes in the database (A2)", async () => {
    const [v] = await h.db
      .insert(schema.productVersions)
      .values({ ...base, productId: "chips", versionNo: 2, status: "pending", needsSecondReview: true, createdBy: a })
      .returning();
    // Self-approval is refused even if the app had a bug.
    await rejectsWith(h.db.update(schema.productVersions).set({ status: "live", approvedBy: a }).where(eq(schema.productVersions.id, v!.id)), /four-eyes/);
    await rejectsWith(h.db.update(schema.productVersions).set({ status: "live" }).where(eq(schema.productVersions.id, v!.id)), /four-eyes/);
    // Inserting straight to live is refused too.
    await rejectsWith(
      h.db.insert(schema.productVersions).values({ ...base, productId: "chips", versionNo: 3, status: "live", needsSecondReview: true, createdBy: a }),
      /four-eyes/,
    );
    await h.db.update(schema.productVersions).set({ status: "live", approvedBy: b }).where(eq(schema.productVersions.id, v!.id));
  });

  it("self-approval only in the open: flagged, with a reason (F1, migration 0019)", async () => {
    const pending = async (versionNo: number) =>
      (await h.db.insert(schema.productVersions).values({ ...base, productId: "chips", versionNo, status: "pending", needsSecondReview: true, createdBy: a }).returning())[0]!;
    const v = await pending(10);
    // The flag without a reason, or a reason without the flag: refused.
    await rejectsWith(h.db.update(schema.productVersions).set({ status: "live", approvedBy: a, selfApproved: true }).where(eq(schema.productVersions.id, v.id)), /four-eyes/);
    await rejectsWith(
      h.db.update(schema.productVersions).set({ status: "live", approvedBy: a, selfApproved: true, reviewNote: "ok" }).where(eq(schema.productVersions.id, v.id)),
      /four-eyes/,
    );
    await rejectsWith(
      h.db.update(schema.productVersions).set({ status: "live", approvedBy: a, reviewNote: "Self-approved: checked the pack" }).where(eq(schema.productVersions.id, v.id)),
      /four-eyes/,
    );
    await h.db
      .update(schema.productVersions)
      .set({ status: "live", approvedBy: a, selfApproved: true, reviewNote: "Self-approved: checked the pack", reviewedAt: new Date() })
      .where(eq(schema.productVersions.id, v.id));
    // Straight to live, self-approved with a reason, works too; the flag can't be changed later.
    const [w] = await h.db
      .insert(schema.productVersions)
      .values({ ...base, productId: "chips", versionNo: 11, status: "live", needsSecondReview: true, createdBy: a, approvedBy: a, selfApproved: true, reviewNote: "Self-approved: solo team" })
      .returning();
    await rejectsWith(h.db.update(schema.productVersions).set({ status: "superseded", selfApproved: false }).where(eq(schema.productVersions.id, w!.id)), /invalid status/);
    await h.db.update(schema.productVersions).set({ status: "superseded" }).where(eq(schema.productVersions.id, w!.id));
  });

  it("one live product per barcode", async () => {
    await expect(h.db.insert(schema.products).values({ id: "chips-dupe", categoryId: "test-snacks", barcode: "5000159484695" })).rejects.toThrow();
    await expect(h.db.insert(schema.products).values({ id: "bad", categoryId: "test-snacks", barcode: "12ab" })).rejects.toThrow();
  });

  it("typo-tolerant search with pg_trgm", async () => {
    const r = (await h.db.execute(
      sql`SELECT id FROM products WHERE word_similarity(${"plantian chps"}, search_text) > 0.3 ORDER BY word_similarity(${"plantian chps"}, search_text) DESC`,
    )) as unknown as { rows: { id: string }[] };
    expect(r.rows.map((x) => x.id)).toContain("chips");
  });

  it("the app role can read the catalogue", async () => {
    const rows = await withUser(h.db, a, (tx) => tx.select().from(schema.products));
    expect(rows.length).toBeGreaterThan(0);
  });
});

describe("submissions and review (Phase 5)", () => {
  let staff: string;
  beforeAll(async () => {
    const [u] = await h.db.insert(schema.users).values({ email: "reviewer@example.com", role: "reviewer" }).returning();
    staff = u!.id;
    await withUser(h.db, a, (tx) => tx.insert(schema.submissions).values({ userId: a, barcode: "5000159484695" }));
    await withUser(h.db, b, (tx) => tx.insert(schema.submissions).values({ userId: b }));
  });

  it("a submitter sees only their own submissions", async () => {
    expect(await withUser(h.db, a, (tx) => tx.select().from(schema.submissions))).toHaveLength(1);
    await expect(withUser(h.db, a, (tx) => tx.insert(schema.submissions).values({ userId: b }))).rejects.toThrow();
  });

  it("staff see all of them, but only with a real staff id", async () => {
    expect(await withStaff(h.db, staff, (tx) => tx.select().from(schema.submissions))).toHaveLength(2);
    // An ordinary user's id passed as "staff" sees nothing.
    expect(await withStaff(h.db, a, (tx) => tx.select().from(schema.submissions))).toHaveLength(0);
    expect(await withStaff(h.db, "00000000-0000-4000-8000-000000000000", (tx) => tx.select().from(schema.submissions))).toHaveLength(0);
  });

  it("background jobs see everything with the system flag", async () => {
    expect(await withSystem(h.db, (tx) => tx.select().from(schema.submissions))).toHaveLength(2);
  });

  it("rules versions: publishing needs a second admin, and published versions are frozen", async () => {
    const [v] = await h.db.insert(schema.rulesVersions).values({ version: "2099.1.1", config: {}, createdBy: a }).returning();
    await rejectsWith(h.db.update(schema.rulesVersions).set({ status: "published", approvedBy: a }).where(eq(schema.rulesVersions.id, v!.id)), /four-eyes/);
    await h.db.update(schema.rulesVersions).set({ status: "published", approvedBy: b, publishedAt: new Date() }).where(eq(schema.rulesVersions.id, v!.id));
    await rejectsWith(h.db.update(schema.rulesVersions).set({ notes: "x" }).where(eq(schema.rulesVersions.id, v!.id)), /can no longer change/);
    await rejectsWith(h.db.delete(schema.rulesVersions).where(eq(schema.rulesVersions.id, v!.id)), /kept for the record/);
  });

  it("one queued job per dedupe key", async () => {
    await h.db.insert(schema.jobs).values({ kind: "ocr", dedupeKey: "ocr:1" });
    await expect(h.db.insert(schema.jobs).values({ kind: "ocr", dedupeKey: "ocr:1" })).rejects.toThrow();
  });
});

describe("recommender tables (migration 0022)", () => {
  const event = (userId: string, impressionId: string, candidateId = "chips") => ({
    userId,
    impressionId,
    productId: "noodles",
    candidateId,
    position: 1,
    event: "shown" as const,
    ranker: "rules",
  });
  const IMP_A = "11111111-1111-4111-8111-111111111111";
  const IMP_B = "22222222-2222-4222-8222-222222222222";
  const IMP_C = "33333333-3333-4333-8333-333333333333";

  it("one user cannot read, write or delete another's rec_events", async () => {
    await withUser(h.db, a, (tx) => tx.insert(schema.recEvents).values(event(a, IMP_A)));
    await withUser(h.db, b, (tx) => tx.insert(schema.recEvents).values(event(b, IMP_B)));
    const mine = await withUser(h.db, a, (tx) => tx.select().from(schema.recEvents));
    expect(mine.map((e) => e.userId)).toEqual([a]);
    expect(await withUser(h.db, a, (tx) => tx.select().from(schema.recEvents).where(eq(schema.recEvents.userId, b)))).toEqual([]);
    await expect(withUser(h.db, a, (tx) => tx.insert(schema.recEvents).values(event(b, IMP_C)))).rejects.toThrow();
    expect(await withUser(h.db, a, (tx) => tx.delete(schema.recEvents).where(eq(schema.recEvents.userId, b)).returning())).toEqual([]);
    expect(await withUser(h.db, b, (tx) => tx.select().from(schema.recEvents))).toHaveLength(1);
  });

  it("the same event for the same impression and candidate is stored once", async () => {
    await expect(withUser(h.db, a, (tx) => tx.insert(schema.recEvents).values(event(a, IMP_A)))).rejects.toThrow();
    await withUser(h.db, a, (tx) => tx.insert(schema.recEvents).values(event(a, IMP_A)).onConflictDoNothing());
    expect(await withUser(h.db, a, (tx) => tx.select().from(schema.recEvents))).toHaveLength(1);
  });

  it("rejects an unknown event and a position outside 1 to 10", async () => {
    await expect(withUser(h.db, a, (tx) => tx.insert(schema.recEvents).values({ ...event(a, IMP_C), event: "bought" as never }))).rejects.toThrow();
    await expect(withUser(h.db, a, (tx) => tx.insert(schema.recEvents).values({ ...event(a, IMP_C), position: 11 }))).rejects.toThrow();
  });

  it("a background job can read events for the export, but not write them", async () => {
    expect((await withSystem(h.db, (tx) => tx.select().from(schema.recEvents))).length).toBeGreaterThanOrEqual(2);
    await expect(withSystem(h.db, (tx) => tx.insert(schema.recEvents).values(event(a, IMP_C)))).rejects.toThrow();
  });

  it("deleting a user deletes their events, and deleting a scan deletes its events", async () => {
    const [u] = await h.db.insert(schema.users).values({ email: "c@example.com" }).returning();
    const c = u!.id;
    const [scan] = await withUser(h.db, c, (tx) => tx.insert(schema.scans).values({ userId: c, productId: "noodles" }).returning());
    await withUser(h.db, c, (tx) =>
      tx.insert(schema.recEvents).values([{ ...event(c, IMP_C), scanId: scan!.id }, event(c, "44444444-4444-4444-8444-444444444444")]),
    );
    await withUser(h.db, c, (tx) => tx.delete(schema.scans).where(eq(schema.scans.id, scan!.id)));
    expect(await withUser(h.db, c, (tx) => tx.select().from(schema.recEvents))).toHaveLength(1);
    await h.db.delete(schema.users).where(eq(schema.users.id, c));
    const left = (await h.db.execute(sql`SELECT count(*)::int AS n FROM rec_events WHERE user_id = ${c}`)) as unknown as { rows: { n: number }[] };
    expect(left.rows[0]!.n).toBe(0);
  });

  it("a second consent purpose is accepted, and no other", async () => {
    await withUser(h.db, a, (tx) => tx.insert(schema.consents).values({ userId: a, purpose: "recommendation_training", policyVersion: "t" }));
    await expect(withUser(h.db, a, (tx) => tx.insert(schema.consents).values({ userId: a, purpose: "marketing" as never, policyVersion: "t" }))).rejects.toThrow();
  });

  it("a second live model of the same kind is refused", async () => {
    await h.db.insert(schema.recModels).values([
      { version: "ranker-2099.1.1", kind: "ranker", status: "live" },
      { version: "ranker-2099.1.2", kind: "ranker" },
      { version: "substitutes-2099.1.1", kind: "substitutes", status: "live" },
    ]);
    await rejectsWith(h.db.update(schema.recModels).set({ status: "live" }).where(eq(schema.recModels.version, "ranker-2099.1.2")), /rec_models_one_live|duplicate key/);
    // Retiring the old one first, in one transaction, is how a model is promoted.
    await h.db.transaction(async (tx) => {
      await tx.update(schema.recModels).set({ status: "retired" }).where(eq(schema.recModels.version, "ranker-2099.1.1"));
      await tx.update(schema.recModels).set({ status: "live" }).where(eq(schema.recModels.version, "ranker-2099.1.2"));
    });
    await expect(h.db.insert(schema.recModels).values({ version: "x", kind: "other" as never })).rejects.toThrow();
  });

  it("neighbours: no self-pairs, rank 1 to 50, and they go with the product", async () => {
    await h.db.insert(schema.products).values([
      { id: "nb-a", categoryId: "test-snacks" },
      { id: "nb-b", categoryId: "test-snacks" },
    ]);
    const row = { productId: "nb-a", neighbourId: "nb-b", similarity: 0.5, rank: 1, modelVersion: "substitutes-2099.1.1" };
    await h.db.insert(schema.productNeighbours).values(row);
    await expect(h.db.insert(schema.productNeighbours).values({ ...row, productId: "nb-b", neighbourId: "nb-b" })).rejects.toThrow();
    await expect(h.db.insert(schema.productNeighbours).values({ ...row, productId: "nb-b", neighbourId: "nb-a", rank: 51 })).rejects.toThrow();
    await expect(h.db.insert(schema.productNeighbours).values({ ...row, productId: "nb-b", neighbourId: "nb-a", similarity: 1.5 })).rejects.toThrow();
    await h.db.delete(schema.products).where(eq(schema.products.id, "nb-b"));
    expect(await h.db.select().from(schema.productNeighbours).where(eq(schema.productNeighbours.productId, "nb-a"))).toEqual([]);
  });

  /** Runs `fn` as one of the Python roles, as the service and the nightly job connect. */
  const asRole = <T>(role: "nutrilens_rec_ro" | "nutrilens_rec_jobs", fn: (tx: Parameters<Parameters<typeof h.db.transaction>[0]>[0]) => Promise<T>) =>
    h.db.transaction(async (tx) => {
      await tx.execute(sql.raw(`SET LOCAL ROLE ${role}`));
      return fn(tx);
    });

  it("the read-only Python role reads the catalogue and no personal table", async () => {
    expect((await asRole("nutrilens_rec_ro", (tx) => tx.select().from(schema.products))).length).toBeGreaterThan(0);
    await asRole("nutrilens_rec_ro", (tx) => tx.select().from(schema.recModels));
    for (const table of ["scans", "rec_events", "rec_judgments", "users", "health_profiles", "consents", "saved_products", "consumption_logs", "offers", "partners"])
      await rejectsWith(asRole("nutrilens_rec_ro", (tx) => tx.execute(sql.raw(`SELECT * FROM ${table}`))), /permission denied/);
    await rejectsWith(asRole("nutrilens_rec_ro", (tx) => tx.execute(sql`DELETE FROM product_neighbours`)), /permission denied/);
    await rejectsWith(asRole("nutrilens_rec_ro", (tx) => tx.execute(sql`UPDATE rec_models SET status = 'live'`)), /permission denied/);
  });

  it("the jobs role writes neighbours and the model registry, and nothing else", async () => {
    await asRole("nutrilens_rec_jobs", async (tx) => {
      await tx.execute(sql`DELETE FROM product_neighbours`);
      await tx.insert(schema.recModels).values({ version: "substitutes-2099.1.2", kind: "substitutes" });
    });
    for (const table of ["scans", "rec_events", "rec_judgments", "users", "health_profiles"])
      await rejectsWith(asRole("nutrilens_rec_jobs", (tx) => tx.execute(sql.raw(`SELECT * FROM ${table}`))), /permission denied/);
    await rejectsWith(asRole("nutrilens_rec_jobs", (tx) => tx.execute(sql`UPDATE products SET status = 'verified'`)), /permission denied/);
    await rejectsWith(asRole("nutrilens_rec_jobs", (tx) => tx.execute(sql`DELETE FROM product_versions`)), /permission denied/);
  });

  it("fills the processing grade of Foodinfo records from their import note", async () => {
    // The migration's own statement, run again: this record was made after it ran.
    await h.db.insert(schema.products).values({ id: "fi-nova", categoryId: "test-snacks", source: "foodinfo" });
    const [v] = await h.db
      .insert(schema.productVersions)
      .values({
        productId: "fi-nova", versionNo: 1, status: "live", categoryId: "test-snacks", kind: "food", name: "Nova test", brand: "T",
        labelBasis: "100g", completeness: 3, needsSecondReview: false, source: "foodinfo",
        notes: ["From Foodinfo (hellofoodinfo.com); not yet checked by NutriLens.", "Foodinfo's processing grade (NOVA): Ultra-processed."],
      })
      .returning();
    await h.db.update(schema.products).set({ currentVersionId: v!.id }).where(eq(schema.products.id, "fi-nova"));
    const backfill = splitSql(MIGRATIONS.find((m) => m.name === "0022_recommender")!.sql).find((q) => q.startsWith("UPDATE products p"))!;
    await h.db.execute(sql.raw(backfill));
    const [p] = await h.db.select().from(schema.products).where(eq(schema.products.id, "fi-nova"));
    expect(p!.processingGrade).toBe("Ultra-processed");
  });
});

describe("0026: 'verified' without proof goes back to unverified", () => {
  it("resets a foreign Open Food Facts record and an assumed drink unit; keeps a proven one", async () => {
    await h.db.insert(schema.categories).values({ id: "test-drinks", name: "Test drinks", kind: "drink" });
    const rows = [
      // Coca-Cola 5449…: Open Food Facts, foreign barcode, no NAFDAC number, nobody confirmed it.
      { id: "t26-foreign", source: "off" as const, barcode: "5449000664686", kind: "food" as const, nafdac: null, originConfirmed: false },
      // A Nigerian barcode, but a drink whose label is per 100 g.
      { id: "t26-unit", source: "off" as const, barcode: "6151100038517", kind: "drink" as const, nafdac: null, originConfirmed: false },
      { id: "t26-615", source: "off" as const, barcode: "6154000230470", kind: "food" as const, nafdac: null, originConfirmed: false },
      { id: "t26-nafdac", source: "off" as const, barcode: "5000159484000", kind: "food" as const, nafdac: "A1-1234", originConfirmed: false },
      { id: "t26-confirmed", source: "off" as const, barcode: "5000159484001", kind: "food" as const, nafdac: null, originConfirmed: true },
      { id: "t26-own", source: "nutrilens" as const, barcode: "5000159484002", kind: "food" as const, nafdac: null, originConfirmed: false },
    ];
    for (const r of rows) {
      await h.db.insert(schema.products).values({ id: r.id, categoryId: "test-snacks", barcode: r.barcode, searchText: r.id, source: r.source, status: "verified", nafdac: r.nafdac, originConfirmed: r.originConfirmed });
      const [v] = await h.db
        .insert(schema.productVersions)
        .values({ productId: r.id, versionNo: 1, status: "live", categoryId: r.kind === "drink" ? "test-drinks" : "test-snacks", kind: r.kind, name: r.id, brand: "T", labelBasis: "100g", completeness: 5, needsSecondReview: false, source: r.source === "off" ? "off" : "nutrilens" })
        .returning();
      await h.db.update(schema.products).set({ currentVersionId: v!.id }).where(eq(schema.products.id, r.id));
    }
    for (const q of splitSql(MIGRATIONS.find((m) => m.name === "0026_reset_unproven_verified")!.sql)) await h.db.execute(sql.raw(q));
    const after = await h.db.select({ id: schema.products.id, status: schema.products.status }).from(schema.products);
    const status = (id: string) => after.find((p) => p.id === id)!.status;
    expect(status("t26-foreign")).toBe("unverified");
    expect(status("t26-unit")).toBe("unverified");
    for (const id of ["t26-615", "t26-nafdac", "t26-confirmed", "t26-own"]) expect(status(id), id).toBe("verified");
    const log = await h.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "catalogue.unproven_verified_reset"));
    expect((log[0]!.metadata as { count: number }).count).toBe(2);
  });
});
