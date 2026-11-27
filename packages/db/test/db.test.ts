import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ALL_TABLES, connect, eq, migrate, schema, sql, withStaff, withSystem, withUser, type DbHandle } from "../src";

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
