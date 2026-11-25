import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NO_NEEDS, type HealthNeeds } from "@nutrilens/rules";
import { connect, eq, migrate, schema, type DbHandle } from "@nutrilens/db";
import type { Session } from "./session";

/**
 * Finding F-01 (loophole P3): "delete my health data" and consent withdrawal must also remove
 * what was derived from it. Afterwards no stored result for the person may still decrypt to
 * anything personal, and their history and log keep working.
 */

process.env.JOBS_INLINE = "0";

let h: DbHandle;
let dal: typeof import("./dal");
let snapshots: typeof import("./snapshots");
let results: typeof import("./results");

const NEEDS: HealthNeeds = { conditions: ["diabetes"], sensitivities: [], customAvoid: ["crayfish"] };
const session = (userId: string): Session => ({ sessionId: userId, userId, role: "user", onboarded: true, mfaFresh: true });

async function personWithResults(email: string) {
  const [u] = await h.db.insert(schema.users).values({ email, onboardedAt: new Date(), ageConfirmedAt: new Date() }).returning();
  const s = session(u!.id);
  await dal.grantConsent(s);
  expect(await dal.saveMyNeeds(s, NEEDS)).toBe("saved");
  for (const id of ["noodles", "malt"]) {
    const r = await dal.createScan(s, id, "search");
    expect(r).toHaveProperty("scanId");
  }
  await h.db.insert(schema.notifications).values({ userId: s.userId, kind: "safety_alert", title: "Check this", body: "Rules changed.", href: "/result/noodles" });
  await h.db.insert(schema.notifications).values({ userId: s.userId, kind: "report_resolved", title: "Thanks", body: "Fixed." });
  return s;
}

async function storedResults(s: Session) {
  const rows = await h.db.select().from(schema.scans).where(eq(schema.scans.userId, s.userId));
  return rows.map((r) => ({ row: r, snap: snapshots.openSnapshot(s.userId, r.resultEnc) }));
}

function expectGeneral(s: Session, stored: Awaited<ReturnType<typeof storedResults>>) {
  const general = results.hashFor(s.userId, NO_NEEDS);
  expect(stored.length).toBe(2);
  for (const { row, snap } of stored) {
    expect(snap).not.toBeNull();
    expect(snap!.assessment.personal).toBe(false);
    expect(JSON.stringify(snap)).not.toMatch(/crayfish.*avoid|your needs|your profile/i);
    expect(snap!.profileHash).toBe(general);
    expect(row.profileHash).toBe(general);
  }
}

beforeAll(async () => {
  h = await connect();
  await migrate(h.db);
  (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
  dal = await import("./dal");
  snapshots = await import("./snapshots");
  results = await import("./results");
  await (await import("./catalogue")).seedDemoCatalogue(h.db);
}, 60_000);

afterAll(async () => h?.close());

describe("F-01: deleting health data removes derived results", () => {
  it("results are personal before", async () => {
    const s = await personWithResults("before@example.com");
    const stored = await storedResults(s);
    expect(stored.some(({ snap }) => snap?.assessment.personal)).toBe(true);
  });

  it("'delete my health data' re-stores every result as a general one and drops safety alerts", async () => {
    const s = await personWithResults("delete@example.com");
    const before = await storedResults(s);
    await dal.deleteMyHealthData(s);
    const after = await storedResults(s);
    expectGeneral(s, after);
    // History still opens the same scans, with their original time and product.
    for (const b of before) {
      const a = after.find((x) => x.row.id === b.row.id)!;
      expect(a.snap!.createdAt).toBe(b.snap!.createdAt);
      expect(a.snap!.product.versionId).toBe(b.snap!.product.versionId);
    }
    const scan = await dal.getMyScan(s, before[0]!.row.id);
    expect(scan?.changed.profile).toBe(false);
    const kinds = (await h.db.select().from(schema.notifications).where(eq(schema.notifications.userId, s.userId))).map((n) => n.kind);
    expect(kinds).toEqual(["report_resolved"]);
  });

  it("withdrawing consent does the same", async () => {
    const s = await personWithResults("withdraw@example.com");
    await dal.withdrawConsent(s);
    expectGeneral(s, await storedResults(s));
  });

  it("other people's results are untouched", async () => {
    const a = await personWithResults("keep@example.com");
    const b = await personWithResults("other@example.com");
    await dal.deleteMyHealthData(b);
    expect((await storedResults(a)).some(({ snap }) => snap?.assessment.personal)).toBe(true);
  });
});
