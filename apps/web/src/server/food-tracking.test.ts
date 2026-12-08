import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, migrate, schema, type DbHandle } from "@nutrilens/db";
import { assess, dailyTargets, NO_NEEDS, type HealthNeeds } from "@nutrilens/rules";
import type { Session } from "./session";

/**
 * Personal food tracking (owner feedback 2026-12-05): fat is stored with each entry, the week is
 * checked against the person's targets, lower options pass their health checks, and the AI
 * review only says what the data supports. In-memory Postgres, explainer on fixtures.
 */

process.env.RESULT_EXPLAINER = "fixture";

const needs = (conditions: string[] = [], sensitivities: string[] = []): HealthNeeds =>
  ({ conditions, sensitivities, customAvoid: [] }) as unknown as HealthNeeds;

describe("food tracking (in-memory Postgres)", () => {
  let h: DbHandle;
  let dal: typeof import("./dal");
  let ft: typeof import("./food-tracking");
  let review: typeof import("./food-review");
  let me: Session;

  beforeAll(async () => {
    h = await connect();
    await migrate(h.db);
    // Imported here, after RESULT_EXPLAINER is set: config is read once, on first import.
    await (await import("./catalogue")).seedDemoCatalogue(h.db);
    (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
    dal = await import("./dal");
    ft = await import("./food-tracking");
    review = await import("./food-review");
    const [u] = await h.db.insert(schema.users).values({ email: "track@example.com", ageConfirmedAt: new Date(), onboardedAt: new Date() }).returning();
    me = { sessionId: randomUUID(), userId: u!.id, role: "user", onboarded: true, mfaFresh: false };
  }, 60_000);

  afterAll(async () => {
    (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = undefined;
    await h?.close();
  });

  async function logNoodles(packs: number) {
    const scan = await dal.createScan(me, "noodles", "search");
    if (typeof scan === "string") throw new Error(scan);
    const r = await dal.createLog(me, { clientId: randomUUID(), scanId: scan.scanId, amount: { packs } });
    if (typeof r === "string") throw new Error(r);
    return r.id;
  }

  it("stores fat and saturated fat with each entry (migration 0024), and exports them", async () => {
    const id = await logNoodles(1);
    // 70 g of a product with 18 g fat and 8 g saturated fat per 100 g.
    expect(await dal.getMyLog(me, id)).toMatchObject({ quantity: 70, fatG: 12.6, saturatesG: 5.6 });
    expect((await dal.myLogCsv(me)).split("\r\n")[1]).toMatch(/,12\.6,5\.6$/);
  });

  it("warns when today's salt goes over the target, names the source, and offers lower options that pass the checks", async () => {
    await logNoodles(3); // + 5.9 g salt: 7.9 g today with the pack above
    const entries = await dal.listMyLogs(me);
    const t = await ft.foodTracking(entries, NO_NEEDS);
    const salt = t.report.nutrients.find((r) => r.target.nutrient === "salt_g")!;
    expect(salt.status).toBe("over");
    expect(salt.message).toMatch(/^You've had about 7\.9 g of salt in the past 7 days from the foods you logged\./);
    expect(salt.message).toContain("All of it came from Chicken Instant Noodles.");
    const swap = t.swaps.find((w) => w.nutrient === "salt_g")!;
    expect(swap.from).toMatchObject({ productId: "noodles", value: 2.8, per: "100 g" });
    expect(swap.options.map((o) => o.id)).toEqual(["noodlesC", "noodlesB"]);
    expect(swap.options.every((o) => o.value <= 2.8 * 0.75)).toBe(true);
  });

  it("uses the person's own targets, and suggests nothing that fails their checks", async () => {
    const entries = await dal.listMyLogs(me);
    const profile = needs(["hypertension", "cholesterol"]);
    const t = await ft.foodTracking(entries, profile);
    expect(t.targets.list.find((x) => x.nutrient === "salt_g")?.amount).toBe(3.75);
    const sat = t.report.nutrients.find((r) => r.target.nutrient === "saturates_g")!;
    expect(sat.target.amount).toBe(13);
    expect(sat.status).toBe("over"); // 22.4 g in a day
    const catalogue = await import("./catalogue");
    for (const w of t.swaps)
      for (const o of w.options) {
        const p = (await catalogue.getProduct(o.id))!;
        expect(assess(p, profile).status).toBe("scored");
      }
  });

  it("no targets or warnings for a baby or toddler profile", async () => {
    const t = await ft.foodTracking(await dal.listMyLogs(me), needs(["infant"]));
    expect(t.targets.applies).toBe(false);
    expect(t.report.nutrients).toEqual([]);
    expect(t.swaps).toEqual([]);
  });

  it("today so far adds up today's entries against the targets", async () => {
    const today = ft.todayTracking(await dal.listMyLogs(me), NO_NEEDS);
    expect(today.find((x) => x.target.nutrient === "salt_g")).toMatchObject({ status: "over" });
  });

  it("the AI review drops a sentence with a number that isn't in the data", async () => {
    const t = await ft.foodTracking(await dal.listMyLogs(me), NO_NEEDS);
    const input = review.reviewInput(t.report, t.targets, t.swaps);
    const r = await review.reviewWeek(input);
    expect(r?.summary).toBe("This week your salt was over your target.");
    expect(r?.tips.join(" ")).not.toContain("999");
    expect(r?.tips).toContain("Try Wholewheat Veg Noodles instead of Chicken Instant Noodles.");
    // A summary with an invented number means no review at all.
    expect(review.groundedReview(input, { summary: "You had 4321 g of salt.", tips: [] }, "x")).toBeNull();
    // What is sent: targets, totals, product names; no account details.
    expect(JSON.stringify(input)).not.toContain("track@example.com");
    expect(dailyTargets(NO_NEEDS).applies).toBe(true);
  });
});
