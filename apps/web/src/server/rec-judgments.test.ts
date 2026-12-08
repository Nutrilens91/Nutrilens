import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, eq, migrate, schema, type DbHandle } from "@nutrilens/db";
import { REC_PROFILES } from "@/lib/rec-profiles";
import { exportEvents, exportJudgments, type EventRow } from "./rec-export-core";
import { FEATURE_NAMES, type Features } from "./rec-features";
import type { Session } from "./session";

/**
 * Staff judgments and the training export (docs/recommender.md; guide procedure 5).
 */

process.env.JOBS_INLINE = "0";

let h: DbHandle;
let judgments: typeof import("./rec-judgments");
let results: typeof import("./results");
let catalogue: typeof import("./catalogue");

const staff = (role: Session["role"] = "reviewer"): Session => ({ sessionId: randomUUID(), userId: randomUUID(), role, onboarded: true, mfaFresh: true });
const PROFILE = "general";

beforeAll(async () => {
  h = await connect();
  await migrate(h.db);
  (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
  judgments = await import("./rec-judgments");
  results = await import("./results");
  catalogue = await import("./catalogue");
  await catalogue.seedDemoCatalogue(h.db);
}, 120_000);

afterAll(async () => h?.close());

describe("judgments", () => {
  it("a task shows only candidates the rules engine allows, without the scanned product, at most eight", async () => {
    const rater = staff();
    const task = await judgments.nextJudgmentTask(rater, PROFILE);
    expect(task).not.toBeNull();
    expect(task!.candidates.length).toBeGreaterThan(0);
    expect(task!.candidates.length).toBeLessThanOrEqual(judgments.TASK_SIZE);
    const { gate } = await results.widePool((await catalogue.getProduct(task!.product.id))!, task!.profile.needs);
    const allowed = new Set(gate.eligible.map((e) => e.product.id));
    for (const c of task!.candidates) {
      expect(allowed.has(c.id)).toBe(true);
      expect(c.id).not.toBe(task!.product.id);
    }
  });

  it("only staff get tasks or can grade; unknown profiles, grades and ineligible candidates are refused", async () => {
    const user = staff("user");
    expect(await judgments.nextJudgmentTask(user, PROFILE)).toBeNull();
    const rater = staff();
    expect(await judgments.nextJudgmentTask(rater, "no-such-profile")).toBeNull();
    const task = (await judgments.nextJudgmentTask(rater, PROFILE))!;
    const pair = { profileKey: PROFILE, productId: task.product.id, candidateId: task.candidates[0]!.id };
    expect(await judgments.saveJudgment(user, { ...pair, grade: 3 })).toBe("invalid");
    for (const grade of [-1, 4, 1.5, Number.NaN]) expect(await judgments.saveJudgment(rater, { ...pair, grade })).toBe("invalid");
    expect(await judgments.saveJudgment(rater, { ...pair, profileKey: "nope", grade: 2 })).toBe("invalid");
    expect(await judgments.saveJudgment(rater, { ...pair, candidateId: task.product.id, grade: 2 })).toBe("invalid");
    expect(await judgments.saveJudgment(rater, { ...pair, candidateId: "no-such-product", grade: 2 })).toBe("invalid");
    expect(await h.db.select().from(schema.recJudgments).where(eq(schema.recJudgments.raterId, rater.userId))).toEqual([]);
  });

  it("a graded pair isn't shown to the same rater again; grading again changes the grade", async () => {
    const rater = staff();
    const first = (await judgments.nextJudgmentTask(rater, PROFILE))!;
    const pair = { profileKey: PROFILE, productId: first.product.id, candidateId: first.candidates[0]!.id };
    expect(await judgments.saveJudgment(rater, { ...pair, grade: 3 })).toBe("saved");
    expect(await judgments.saveJudgment(rater, { ...pair, grade: 1 })).toBe("saved");
    const mine = await h.db.select().from(schema.recJudgments).where(eq(schema.recJudgments.raterId, rater.userId));
    expect(mine.map((j) => j.grade)).toEqual([1]);
    const next = await judgments.nextJudgmentTask(rater, PROFILE);
    const again = next && next.product.id === pair.productId ? next.candidates.map((c) => c.id) : [];
    expect(again).not.toContain(pair.candidateId);
  });

  it("a second rater is first given pairs someone else graded, and agreement is counted", async () => {
    await h.db.delete(schema.recJudgments);
    // Which product comes first depends on the rater's id: take a rater whose first task has two candidates.
    let a = staff();
    let task = (await judgments.nextJudgmentTask(a, PROFILE))!;
    for (let i = 0; i < 40 && task.candidates.length < 2; i++) {
      a = staff();
      task = (await judgments.nextJudgmentTask(a, PROFILE))!;
    }
    expect(task.candidates.length).toBeGreaterThanOrEqual(2);
    const b = staff("admin");
    expect(task.overlap).toBe(false);
    const graded = task.candidates.slice(0, 2);
    for (const c of graded) await judgments.saveJudgment(a, { profileKey: PROFILE, productId: task.product.id, candidateId: c.id, grade: 2 });
    const second = (await judgments.nextJudgmentTask(b, PROFILE))!;
    expect(second.overlap).toBe(true);
    expect(second.product.id).toBe(task.product.id);
    expect(second.candidates.map((c) => c.id).sort()).toEqual(graded.map((c) => c.id).sort());
    await judgments.saveJudgment(b, { profileKey: PROFILE, productId: task.product.id, candidateId: graded[0]!.id, grade: 2 });
    await judgments.saveJudgment(b, { profileKey: PROFILE, productId: task.product.id, candidateId: graded[1]!.id, grade: 0 });
    const p = await judgments.judgmentProgress(b);
    expect(p).toMatchObject({ total: 4, mine: 2, pairs: 2, doubled: 2, agreeExact: 1, agreeWithinOne: 1 });
    expect(p.byProfile.map((x) => x.key)).toEqual(REC_PROFILES.map((x) => x.key));
    expect((await judgments.judgmentProgress(staff("user"))).total).toBe(0);
  });

  it("the export gives one line per pair with the app's features, and leaves out what is no longer eligible", async () => {
    const rows = await h.db.select().from(schema.recJudgments);
    const productId = rows[0]!.productId;
    const { gate, featuresOf } = await results.widePool((await catalogue.getProduct(productId))!, REC_PROFILES[0]!.needs);
    const out = await exportJudgments([...rows, { raterId: randomUUID(), profileKey: PROFILE, productId, candidateId: "gone-product", grade: 3 }], async (_profile, _product, ids) => {
      const found = new Map<string, Features>();
      for (const e of gate.eligible) if (ids.includes(e.product.id)) found.set(e.product.id, featuresOf(e));
      return found;
    });
    expect(out.stats).toMatchObject({ judgments: 5, pairs: 3, exported: 2, noLongerEligible: 1, raters: 3 });
    for (const j of out.judgments) {
      expect(Object.keys(j.features).sort()).toEqual([...FEATURE_NAMES].sort());
      expect(j.query_id).toBe(`${PROFILE}|${productId}`);
      expect(Number.isInteger(j.grade)).toBe(true);
      expect(JSON.stringify(j)).not.toMatch(/rater/i);
    }
    expect(out.judgments.map((j) => j.grades.slice().sort()).sort()).toEqual([[0, 2], [2, 2]]);
  });
});

describe("the events export", () => {
  const features = (conds: string[]): Features => Object.fromEntries(FEATURE_NAMES.map((n) => [n, n.startsWith("cond_") ? (conds.includes(n.slice(5)) ? 1 : 0) : 0.5]));
  const at = new Date("2026-12-01T10:11:12Z");
  let n = 0;
  const newId = () => `id-${++n}`;
  function impression(userId: string, conds: string[], did: EventRow["event"][] = []): EventRow[] {
    const impressionId = randomUUID();
    const base = { userId, impressionId, productId: "scanned", ranker: "rules", shuffled: false, createdAt: at };
    return [
      { ...base, candidateId: "a", position: 1, event: "shown", featuresEnc: JSON.stringify(features(conds)) },
      { ...base, candidateId: "b", position: 2, event: "shown", featuresEnc: JSON.stringify(features(conds)) },
      ...did.map((event) => ({ ...base, candidateId: "b", position: 2, event, featuresEnc: null })),
    ];
  }
  const open = (_user: string, enc: string) => (enc === "broken" ? null : (JSON.parse(enc) as Features));

  it("drops condition combinations fewer than five people share, however many impressions they have", () => {
    const common = Array.from({ length: 5 }, () => randomUUID());
    const rare = Array.from({ length: 4 }, () => randomUUID());
    const rows = [
      ...common.flatMap((u) => impression(u, ["diabetes"])),
      ...rare.flatMap((u) => [...impression(u, ["diabetes", "kidney"]), ...impression(u, ["diabetes", "kidney"])]),
    ];
    const { events, stats } = exportEvents(rows, open, { newId });
    expect(stats).toMatchObject({ people: 5, impressions: 5, rows: 10, rare: 8, rareCombinations: 1, unreadable: 0 });
    expect(events.every((e) => e.features.cond_kidney === 0)).toBe(true);
    // The floor can be raised, never switched off by a silly value.
    expect(exportEvents(rows, open, { newId, minPeople: 6 }).stats.rows).toBe(0);
  });

  it("carries no user id, scan id or time of day, and marks what the person did", () => {
    const people = Array.from({ length: 5 }, () => randomUUID());
    const rows = people.flatMap((u, i) => impression(u, [], i === 0 ? ["tapped", "saved"] : []));
    const { events } = exportEvents(rows, open, { newId });
    const text = JSON.stringify(events);
    for (const u of people) expect(text).not.toContain(u);
    for (const r of rows) expect(text).not.toContain(r.impressionId);
    expect(text).not.toContain("10:11");
    expect(events.every((e) => e.day === "2026-12-01")).toBe(true);
    const acted = events.filter((e) => e.tapped || e.saved);
    expect(acted).toHaveLength(1);
    expect(acted[0]).toMatchObject({ candidate_id: "b", position: 2, tapped: true, saved: true, compared: false, eaten: false });
    // One made-up id per person and per impression.
    expect(new Set(events.map((e) => e.person)).size).toBe(5);
    expect(new Set(events.map((e) => e.query_id)).size).toBe(5);
  });

  it("an impression whose features can't be read is left out and counted", () => {
    const people = Array.from({ length: 5 }, () => randomUUID());
    const rows = people.flatMap((u) => impression(u, []));
    const broken = impression(people[0]!, []).map((r) => ({ ...r, featuresEnc: r.featuresEnc ? "broken" : null }));
    const { stats } = exportEvents([...rows, ...broken], open, { newId });
    expect(stats).toMatchObject({ impressions: 5, unreadable: 1 });
  });
});
