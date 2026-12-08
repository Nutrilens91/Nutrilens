import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, eq, migrate, schema, type DbHandle } from "@nutrilens/db";
import { parseProductInput, type ProductInput } from "@/lib/product-form";
import type { Session } from "./session";

process.env.JOBS_INLINE = "0"; // publishing queues re-checks; don't run them against a closed database

/**
 * Pending issues after Retest 4, F1 to F5: one admin can publish, verify, reject and restore,
 * openly (reason, audit log, "Self-approved"), and only when REQUIRE_SECOND_REVIEW is off.
 */

let h: DbHandle;
let admin: typeof import("./catalogue-admin");
let config: typeof import("./config").config;
const sessions: Record<"a" | "b" | "r", Session> = {} as never;

const input = (o: Record<string, string> = {}): ProductInput => {
  const r = parseProductInput({
    name: "Crunchy Test Biscuit",
    brand: "Testbake",
    categoryId: "biscuits",
    kind: "food",
    packSize: "100",
    basis: "100g",
    ingredientsText: "Wheat flour, sugar, palm oil, salt",
    energyKcal: "476",
    fat: "20",
    saturates: "9",
    sugars: "25",
    salt: "0.8",
    carbs: "68",
    protein: "6",
    ...o,
  });
  if (!r.ok) throw new Error(r.errors.join(" "));
  return r.value;
};

const setSecondReview = (on: boolean) => ((config as { requireSecondReview: boolean }).requireSecondReview = on);

beforeAll(async () => {
  h = await connect();
  await migrate(h.db);
  (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
  for (const [k, role] of [["a", "admin"], ["b", "admin"], ["r", "reviewer"]] as const) {
    const [u] = await h.db.insert(schema.users).values({ email: `${k}-staff@example.com`, role }).returning({ id: schema.users.id });
    sessions[k] = { sessionId: `s-${k}`, userId: u!.id, role, onboarded: true, mfaFresh: true };
  }
  admin = await import("./catalogue-admin");
  config = (await import("./config")).config;
}, 120_000);

afterAll(async () => {
  setSecondReview(true);
  await h?.close();
});

describe("F1: self-approval", () => {
  it("is refused while REQUIRE_SECOND_REVIEW is on (the default)", async () => {
    setSecondReview(true);
    expect(config.requireSecondReview).toBe(true);
    const now = await admin.proposeVersion(sessions.a, input({ name: "On Biscuit" }), { selfApproveReason: "Checked the pack" });
    expect(now.ok).toBe(false);
    const r = await admin.proposeVersion(sessions.a, input({ name: "On Biscuit" }));
    expect(r.ok && r.status).toBe("pending");
    const pending = (await admin.adminGetProduct((r as { productId: string }).productId))!.pending!;
    const own = await admin.approveVersion(sessions.a, pending.id, "Checked the pack myself");
    expect(own.ok).toBe(false);
    // A second admin still can.
    expect((await admin.approveVersion(sessions.b, pending.id, "")).ok).toBe(true);
  });

  it("with the rule off, an admin approves their own change with a reason, recorded and marked", async () => {
    setSecondReview(false);
    try {
      const r = await admin.proposeVersion(sessions.a, input({ name: "Solo Biscuit" }));
      expect(r.ok && r.status).toBe("pending");
      const id = (r as { productId: string }).productId;
      const pending = (await admin.adminGetProduct(id))!.pending!;
      expect((await admin.approveVersion(sessions.a, pending.id, "ok")).ok).toBe(false); // reason too short
      expect((await admin.approveVersion(sessions.a, pending.id, "Checked against a pack from Lagos")).ok).toBe(true);

      const data = (await admin.adminGetProduct(id))!;
      expect(data.live?.selfApproved).toBe(true);
      expect(data.live?.reviewNote).toBe("Self-approved: Checked against a pack from Lagos");
      expect(data.product.status).toBe("unverified");
      const [log] = await h.db.select().from(schema.auditLog).where(eq(schema.auditLog.target, `product_version:${pending.id}`));
      expect(log?.action).toBe("catalogue.version_self_approved");
      expect(log?.actorId).toBe(sessions.a.userId);
      expect((log?.metadata as { reason?: string }).reason).toBe("Checked against a pack from Lagos");
    } finally {
      setSecondReview(true);
    }
  });

  it("publishes straight from the editor with a reason; a reviewer can never self-approve", async () => {
    setSecondReview(false);
    try {
      const r = await admin.proposeVersion(sessions.a, input({ name: "Quick Biscuit", verify: "yes" }), { selfApproveReason: "Pack bought in Abuja" });
      expect(r.ok && r.status).toBe("live");
      expect(r.ok && r.selfApproved).toBe(true);
      expect((await admin.adminGetProduct((r as { productId: string }).productId))!.product.status).toBe("verified");
      const rev = await admin.proposeVersion(sessions.r, input({ name: "Reviewer Biscuit" }), { selfApproveReason: "Pack bought in Abuja" });
      expect(rev.ok).toBe(false);
    } finally {
      setSecondReview(true);
    }
  });
});

describe("F3, F4, F5: verify, pending, removed", () => {
  it("the queue lists unchecked products; Verify publishes them as checked (solo admin)", async () => {
    setSecondReview(false);
    try {
      const r = await admin.proposeVersion(sessions.a, input({ name: "Queue Biscuit" }), { selfApproveReason: "Typed from the pack" });
      const id = (r as { productId: string }).productId;
      const before = await admin.verificationQueue({ q: "Queue Biscuit" });
      expect(before.items.map((x) => x.id)).toEqual([id]);
      expect(before.items[0]?.trust).toBe("community");

      const v = await admin.verifyAsIs(sessions.a, id, "Checked against the pack");
      expect(v.ok && v.status).toBe("live");
      expect((await admin.adminGetProduct(id))!.product.status).toBe("verified");
      expect((await admin.verificationQueue({ q: "Queue Biscuit" })).items).toEqual([]);
    } finally {
      setSecondReview(true);
    }
  });

  it("with the rule on, Verify waits on Pending changes, with the diff's live version", async () => {
    setSecondReview(false);
    const r = await admin.proposeVersion(sessions.a, input({ name: "Pending Biscuit" }), { selfApproveReason: "Typed from the pack" });
    setSecondReview(true);
    const id = (r as { productId: string }).productId;
    const v = await admin.verifyAsIs(sessions.a, id);
    expect(v.ok && v.status).toBe("pending");
    const list = await admin.pendingChanges();
    const mine = list.find((x) => x.version.productId === id);
    expect(mine?.live?.name).toBe("Pending Biscuit");
    expect(mine?.version.verifies).toBe(true);
    expect(mine?.author).toBe("a-staff@example.com");
    expect((await admin.verificationQueue({ q: "Pending Biscuit" })).items[0]?.pending).toBe(true);
  });

  it("Reject takes a product out; an admin restores it from Removed products", async () => {
    setSecondReview(false);
    const r = await admin.proposeVersion(sessions.a, input({ name: "Wrong Biscuit" }), { selfApproveReason: "Typed from the pack" });
    setSecondReview(true);
    const id = (r as { productId: string }).productId;
    expect((await admin.rejectProduct(sessions.r, id, "x")).ok).toBe(false);
    expect((await admin.rejectProduct(sessions.r, id, "Not sold in Nigeria")).ok).toBe(true);
    expect((await admin.adminGetProduct(id))!.product.status).toBe("rejected");

    const removed = await admin.adminListRemoved(sessions.r, "Wrong Biscuit");
    expect(removed.items.map((x) => x.productId)).toEqual([id]);
    expect(removed.items[0]?.reason).toBe("rejected: Not sold in Nigeria");

    expect((await admin.restoreRemoved(sessions.r, [id])).ok).toBe(false); // admins only
    expect(await admin.restoreRemoved(sessions.a, [id])).toEqual({ ok: true, restored: 1 });
    expect((await admin.adminGetProduct(id))!.product.status).toBe("unverified");
    expect((await admin.adminListRemoved(sessions.a, "Wrong Biscuit")).items).toEqual([]);
    const [back] = await h.db.select().from(schema.restoredProducts).where(eq(schema.restoredProducts.productId, id));
    expect(back?.hadIngredients).toBe(true);
    const [log] = await h.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "catalogue.restored"));
    expect(log?.actorId).toBe(sessions.a.userId);
    // Twice is harmless.
    expect((await admin.restoreRemoved(sessions.a, [id])).ok).toBe(false);
  });
});

describe("Re-verification flags in the verification queue", () => {
  const make = async (name: string) => {
    setSecondReview(false);
    try {
      const r = await admin.proposeVersion(sessions.a, input({ name }), { selfApproveReason: "Typed from the pack" });
      const id = (r as { productId: string }).productId;
      return { id, versionId: (await admin.adminGetProduct(id))!.product.currentVersionId! };
    } finally {
      setSecondReview(true);
    }
  };
  const flag = (productId: string, versionId: string, severity: "high" | "medium") =>
    h.db.insert(schema.productRechecks).values({
      productId,
      versionId,
      severity,
      reportDate: "2026-12-05",
      findings: [{ code: "NUTRIENT_DIFFERS", severity, source: "Open Food Facts", text: "Sugars: NutriLens 23 g, source 9.2 g per 100 g." }],
    });

  it("puts flagged products first, high before medium, with what was found", async () => {
    const plain = await make("Flagcheck Plain");
    const med = await make("Flagcheck Medium");
    const high = await make("Flagcheck High");
    await flag(med.id, med.versionId, "medium");
    await flag(high.id, high.versionId, "high");
    const q = await admin.verificationQueue({ q: "Flagcheck" });
    expect(q.items.map((x) => x.id)).toEqual([high.id, med.id, plain.id]);
    expect(q.items[0]?.recheck?.findings[0]?.text).toContain("Sugars");
    expect(q.items[2]?.recheck).toBeNull();
    const only = await admin.verificationQueue({ q: "Flagcheck", flagged: true });
    expect(only.items.map((x) => x.id)).toEqual([high.id, med.id]);
    expect(only.flaggedTotal).toBeGreaterThanOrEqual(2);
  });

  it("a flag about an older version no longer shows (staff fixed the record)", async () => {
    const p = await make("Flagcheck Fixed");
    await flag(p.id, "00000000-0000-0000-0000-000000000000", "high");
    expect((await admin.verificationQueue({ q: "Flagcheck Fixed" })).items[0]?.recheck).toBeNull();
  });

  it("Dismiss needs a reason, clears the flag and is audited", async () => {
    const p = await make("Flagcheck Dismiss");
    await flag(p.id, p.versionId, "high");
    expect((await admin.dismissRecheck(sessions.r, p.id, "")).ok).toBe(false);
    expect((await admin.dismissRecheck(sessions.r, p.id, "Matches the pack; source is old")).ok).toBe(true);
    expect((await admin.verificationQueue({ q: "Flagcheck Dismiss" })).items[0]?.recheck).toBeNull();
    expect((await admin.dismissRecheck(sessions.r, p.id, "Again")).ok).toBe(false);
    const [log] = await h.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "catalogue.recheck_dismissed"));
    expect(log?.target).toBe(`product:${p.id}`);
  });
});
