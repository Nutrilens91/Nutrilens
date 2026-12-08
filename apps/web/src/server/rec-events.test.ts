import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NO_NEEDS } from "@nutrilens/rules";
import { connect, eq, migrate, schema, type DbHandle } from "@nutrilens/db";
import type { OptionBrief, ResultSnapshot } from "@/lib/catalogue-types";
import type { Session } from "./session";

/**
 * Recommendation events and the learned ordering, through the real data layer
 * (docs/recommender.md; guide procedures 5 and 7):
 * - nothing is stored without the separate opt-in, and withdrawing it deletes what was stored;
 * - what is stored is what was shown;
 * - a follow-up (tap, save, eaten) needs the person's own impression;
 * - whatever a ranking service answers, a result only offers what the rules engine allowed.
 */

process.env.JOBS_INLINE = "0";

let h: DbHandle;
let dal: typeof import("./dal");
let log: typeof import("./log");
let rec: typeof import("./rec-events");
let results: typeof import("./results");
let catalogue: typeof import("./catalogue");
let features: typeof import("./rec-features");
let lookups: typeof import("./rec-lookups");

const session = (userId: string): Session => ({ sessionId: userId, userId, role: "user", onboarded: true, mfaFresh: true });
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A product in the demo catalogue whose general result offers at least two options. */
let SCANNED = "";
let OPTIONS: string[] = [];

async function person(optIn: boolean): Promise<Session> {
  const [u] = await h.db.insert(schema.users).values({ email: `${randomUUID()}@example.com`, onboardedAt: new Date(), ageConfirmedAt: new Date() }).returning();
  const s = session(u!.id);
  if (optIn) expect(await dal.grantConsent(s, "recommendation_training")).toBe(true);
  return s;
}

const events = (s: Session) => h.db.select().from(schema.recEvents).where(eq(schema.recEvents.userId, s.userId));

/** Event rows are written after the response: wait until `n` are there (or the time is up). */
async function eventually(s: Session, n: number, ms = 4000) {
  const until = Date.now() + ms;
  let rows = await events(s);
  while (rows.length < n && Date.now() < until) {
    await pause(40);
    rows = await events(s);
  }
  return rows;
}

async function scan(s: Session, productId = SCANNED) {
  const r = await dal.createScan(s, productId, "search");
  if (typeof r === "string") throw new Error(`scan failed: ${r}`);
  const [row] = await h.db.select().from(schema.scans).where(eq(schema.scans.id, r.scanId));
  const { openSnapshot } = await import("./snapshots");
  const snap = openSnapshot(s.userId, row!.resultEnc)!;
  return { scanId: r.scanId, snap, shown: rec.shownOptions(snap).map((o) => o.id) };
}

beforeAll(async () => {
  h = await connect();
  await migrate(h.db);
  (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
  dal = await import("./dal");
  log = await import("./log");
  rec = await import("./rec-events");
  results = await import("./results");
  catalogue = await import("./catalogue");
  features = await import("./rec-features");
  lookups = await import("./rec-lookups");
  await catalogue.seedDemoCatalogue(h.db);
  const ids = (await h.db.select({ id: schema.products.id }).from(schema.products)).map((r) => r.id);
  for (const id of ids) {
    const p = await catalogue.getProduct(id);
    if (!p) continue;
    const snap = await results.buildResult(p, NO_NEEDS, null, "search");
    const shown = rec.shownOptions(snap).map((o) => o.id);
    if (shown.length > OPTIONS.length) [SCANNED, OPTIONS] = [id, shown];
  }
  expect(OPTIONS.length, "the demo catalogue has a product with two or more options").toBeGreaterThanOrEqual(2);
}, 120_000);

afterEach(async () => {
  vi.unstubAllEnvs();
  lookups.resetRecLookupCaches();
  results.clearResultCache();
  (await import("./recommender")).resetRecommenderBreaker();
});

afterAll(async () => h?.close());

describe("consent", () => {
  it("without the opt-in, viewing options and acting on them stores nothing", async () => {
    const s = await person(false);
    const { scanId, shown } = await scan(s);
    expect(shown.length).toBeGreaterThan(0);
    dal.recordOptionEvent(s, "tapped", shown[0]!, scanId);
    await dal.setSaved(s, shown[0]!, true);
    expect(await rec.writeShown(s.userId, { scanId, snapshot: (await scan(s)).snap, features: null, shuffled: false })).toBe(0);
    expect(await rec.writeFollowUp(s.userId, "compared", shown[0]!, scanId)).toBe(false);
    await pause(400);
    expect(await events(s)).toEqual([]);
    expect(await dal.myRecConsent(s)).toBe(false);
  });

  it("the health consent alone is not the opt-in", async () => {
    const s = await person(false);
    await dal.grantConsent(s);
    await scan(s);
    await pause(400);
    expect(await events(s)).toEqual([]);
  });

  it("with the opt-in, one 'shown' row per option displayed, in the order displayed", async () => {
    const s = await person(true);
    const { scanId, snap, shown } = await scan(s);
    const rows = (await eventually(s, shown.length)).sort((a, b) => a.position - b.position);
    expect(rows.map((r) => r.candidateId)).toEqual(shown);
    expect(rows.map((r) => r.position)).toEqual(shown.map((_, i) => i + 1));
    for (const r of rows) {
      expect(r).toMatchObject({ event: "shown", scanId, impressionId: scanId, productId: snap.product.id, ranker: "rules" });
      // The snapshot is encrypted and bound to its owner.
      expect(r.featuresEnc).toBeTruthy();
      expect(r.featuresEnc).not.toContain("score_delta");
      const f = rec.openFeatures(s.userId, r.featuresEnc);
      expect(Object.keys(f ?? {}).sort()).toEqual([...features.FEATURE_NAMES].sort());
      expect(rec.openFeatures(randomUUID(), r.featuresEnc)).toBeNull();
    }
    // Looking again at the same stored result adds nothing.
    expect(await rec.writeShown(s.userId, { scanId, snapshot: snap, features: null, shuffled: false })).toBe(0);
  });

  it("withdrawing the opt-in deletes the rows and stops new ones; the health consent stays", async () => {
    const s = await person(true);
    await dal.grantConsent(s);
    const { shown } = await scan(s);
    expect((await eventually(s, shown.length)).length).toBe(shown.length);
    await dal.withdrawConsent(s, "recommendation_training");
    expect(await events(s)).toEqual([]);
    expect(await dal.myRecConsent(s)).toBe(false);
    const consents = await h.db.select().from(schema.consents).where(eq(schema.consents.userId, s.userId));
    expect(consents.find((c) => c.purpose === "health_data")?.withdrawnAt).toBeNull();
    await scan(s);
    await pause(400);
    expect(await events(s)).toEqual([]);
  });

  it("withdrawing the health consent, or deleting health data, deletes the rows too (they hold condition flags)", async () => {
    for (const act of ["withdraw", "delete"] as const) {
      const s = await person(true);
      await dal.grantConsent(s);
      const { shown } = await scan(s);
      expect((await eventually(s, shown.length)).length).toBe(shown.length);
      if (act === "withdraw") await dal.withdrawConsent(s);
      else await dal.deleteMyHealthData(s);
      expect(await events(s)).toEqual([]);
    }
  });

  it("deleting the account or the scan takes the rows with it", async () => {
    const a = await person(true);
    const first = await scan(a);
    await eventually(a, first.shown.length);
    await h.db.delete(schema.scans).where(eq(schema.scans.id, first.scanId));
    expect(await events(a)).toEqual([]);
    const second = await scan(a);
    await eventually(a, second.shown.length);
    await h.db.delete(schema.users).where(eq(schema.users.id, a.userId));
    expect(await events(a)).toEqual([]);
  });

  it("the data export includes the person's events, readable", async () => {
    const s = await person(true);
    const { shown } = await scan(s);
    await eventually(s, shown.length);
    const out = (await dal.exportMyData(s))!;
    expect(out.recommendationEvents.length).toBe(shown.length);
    expect(out.recommendationEvents[0]).toMatchObject({ event: "shown", orderedBy: "rules" });
    expect(out.recommendationEvents[0]!.features).toHaveProperty("score_delta");
  });
});

describe("follow-ups", () => {
  it("a tap or compare is stored once, with the position it was shown at", async () => {
    const s = await person(true);
    const { scanId, shown } = await scan(s);
    await eventually(s, shown.length);
    const second = shown[1]!;
    expect(await rec.writeFollowUp(s.userId, "tapped", second, scanId)).toBe(true);
    expect(await rec.writeFollowUp(s.userId, "tapped", second, scanId)).toBe(false);
    expect(await rec.writeFollowUp(s.userId, "compared", second, scanId)).toBe(true);
    const rows = (await events(s)).filter((r) => r.event !== "shown");
    expect(rows.map((r) => r.event).sort()).toEqual(["compared", "tapped"]);
    for (const r of rows) expect(r).toMatchObject({ candidateId: second, position: 2, impressionId: scanId, featuresEnc: null });
  });

  it("someone else's impression id, a product that wasn't offered, or a malformed id records nothing", async () => {
    const owner = await person(true);
    const other = await person(true);
    const { scanId, shown } = await scan(owner);
    await eventually(owner, shown.length);
    expect(await rec.writeFollowUp(other.userId, "tapped", shown[0]!, scanId)).toBe(false);
    expect(await rec.writeFollowUp(owner.userId, "tapped", SCANNED, scanId)).toBe(false);
    expect(await rec.writeFollowUp(owner.userId, "tapped", shown[0]!, randomUUID())).toBe(false);
    expect(await rec.writeFollowUp(owner.userId, "tapped", "x'; DROP TABLE rec_events;--", scanId)).toBe(false);
    expect(await rec.writeFollowUp(owner.userId, "tapped", shown[0]!, "not-a-uuid")).toBe(false);
    dal.recordOptionEvent(other, "tapped", shown[0]!, scanId);
    await pause(300);
    expect(await events(other)).toEqual([]);
    expect((await events(owner)).every((r) => r.event === "shown")).toBe(true);
  });

  it("saving or logging an option the person was shown is noted; one they weren't shown is not", async () => {
    const s = await person(true);
    const { shown } = await scan(s);
    await eventually(s, shown.length);
    const pick = shown[0]!;
    expect(await dal.setSaved(s, pick, true)).toMatchObject({ saved: true });
    // Logging needs a scan of the product itself (that scan's own options are another impression).
    const own = await scan(s, pick);
    const made = await log.createLog(s, { clientId: randomUUID(), scanId: own.scanId, amount: { packs: 1 } });
    expect(typeof made).not.toBe("string");
    const until = Date.now() + 4000;
    let kinds: string[] = [];
    while (Date.now() < until) {
      kinds = (await events(s)).filter((r) => r.candidateId === pick && r.event !== "shown").map((r) => r.event).sort();
      if (kinds.length >= 2) break;
      await pause(40);
    }
    expect(kinds).toEqual(["eaten", "saved"]);
    // The scanned product itself was never an option.
    await dal.setSaved(s, SCANNED, true);
    await pause(300);
    expect((await events(s)).filter((r) => r.candidateId === SCANNED && r.event === "saved")).toEqual([]);
  });
});

describe("shuffling for position bias", () => {
  const opt = (id: string): OptionBrief => ({ id }) as OptionBrief;
  const snapOf = (alternatives: string[], unverified?: string[]): ResultSnapshot =>
    ({ alternatives: alternatives.map(opt), ...(unverified ? { unverifiedOptions: unverified.map(opt) } : {}) }) as ResultSnapshot;

  it("reorders only the first three of each tier, never across tiers, and keeps the same set", () => {
    const snap = snapOf(["a", "b", "c", "d", "e"], ["u", "v", "w", "x"]);
    for (let seed = 0; seed < 50; seed++) {
      let n = seed;
      const { snapshot } = rec.shuffleOptions(snap, (k) => (n = (n * 7 + 3) % 101) % k);
      const alt = snapshot.alternatives.map((o) => o.id);
      const unv = (snapshot.unverifiedOptions ?? []).map((o) => o.id);
      expect([...alt.slice(0, 3)].sort()).toEqual(["a", "b", "c"]);
      expect(alt.slice(3)).toEqual(["d", "e"]);
      expect([...unv.slice(0, 3)].sort()).toEqual(["u", "v", "w"]);
      expect(unv.slice(3)).toEqual(["x"]);
    }
  });

  it("says when nothing changed, and doesn't invent an unverified list", () => {
    const one = snapOf(["a"]);
    expect(rec.shuffleOptions(one)).toEqual({ snapshot: one, changed: false });
    const swapped = rec.shuffleOptions(snapOf(["a", "b"]), () => 0);
    expect(swapped.changed).toBe(true);
    expect(swapped.snapshot.alternatives.map((o) => o.id)).toEqual(["b", "a"]);
    expect(swapped.snapshot).not.toHaveProperty("unverifiedOptions");
  });

  it("one impression in ten", () => {
    expect(rec.shouldShuffle(() => 0)).toBe(true);
    for (let i = 1; i < rec.SHUFFLE_ONE_IN; i++) expect(rec.shouldShuffle(() => i)).toBe(false);
  });
});

describe("the result builder with a ranking service", () => {
  const SECRET = "s".repeat(40);
  let server: Server;
  let answer: (ids: string[]) => unknown = (ids) => ({ model: "test-1", ranked: ids.map((id, i) => ({ id, score: -i, top_features: [] })) });
  let asked: { candidates: { id: string; features: Record<string, number> }[]; history: string[] }[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const parsed = JSON.parse(body) as (typeof asked)[number];
        asked.push(parsed);
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer(parsed.candidates.map((c) => c.id))));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  });
  afterAll(() => void server?.close());

  function ml() {
    vi.stubEnv("RECOMMENDER", "ml");
    vi.stubEnv("RECOMMENDER_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    vi.stubEnv("RECOMMENDER_SECRET", SECRET);
    vi.stubEnv("RECOMMENDER_TIMEOUT_MS", "1500");
    asked = [];
  }
  const build = async (userId: string | null = null) => results.buildResult((await catalogue.getProduct(SCANNED))!, NO_NEEDS, userId, "search");
  const ids = (s: ResultSnapshot) => rec.shownOptions(s).map((o) => o.id);

  it("RECOMMENDER unset: the rule order, marked as such, and the service is never called", async () => {
    asked = [];
    const snap = await build();
    expect(ids(snap)).toEqual(OPTIONS);
    expect(snap.ranker).toBe("rules");
    expect(asked).toEqual([]);
  });

  it("ml: the service's order is used, and only among what the rules allowed", async () => {
    ml();
    answer = (c) => ({ model: "test-1", ranked: [...c].reverse().map((id, i) => ({ id, score: -i, top_features: ["has_nafdac"] })) });
    const snap = await build();
    expect(snap.ranker).toBe("test-1");
    expect(asked.length).toBe(1);
    // Every candidate went out with the full feature vector, and nothing about the person.
    for (const c of asked[0]!.candidates) expect(Object.keys(c.features).sort()).toEqual([...features.FEATURE_NAMES].sort());
    expect(JSON.stringify(asked[0])).not.toMatch(/user|email|session/i);
    const sent = asked[0]!.candidates.map((c) => c.id);
    for (const id of ids(snap)) expect(sent).toContain(id);
    // No learned neighbours and no similarity floor here, so the set offered is the rule set.
    expect([...ids(snap)].sort()).toEqual([...OPTIONS].sort());
  });

  it("ml: an answer naming a product that wasn't sent is thrown away", async () => {
    ml();
    answer = (c) => ({ model: "evil-1", ranked: ["noodles-not-eligible", ...c.slice(1)].map((id, i) => ({ id, score: -i, top_features: [] })) });
    const snap = await build();
    expect(snap.ranker).toBe("rules");
    expect(ids(snap)).toEqual(OPTIONS);
  });

  it("ml: with the service down the result is the rule result", async () => {
    ml();
    vi.stubEnv("RECOMMENDER_URL", "http://127.0.0.1:1");
    const snap = await build();
    expect(snap.ranker).toBe("rules");
    expect(ids(snap)).toEqual(OPTIONS);
  });

  it("ab: guests always get the rule order; a signed-in person always gets the same half", async () => {
    ml();
    vi.stubEnv("RECOMMENDER", "ab");
    const { rankerModeFor } = await import("./recommender");
    expect(rankerModeFor(null)).toBe("rules");
    const people = Array.from({ length: 200 }, () => randomUUID());
    const first = people.map((p) => rankerModeFor(p));
    expect(people.map((p) => rankerModeFor(p))).toEqual(first);
    const share = first.filter((m) => m === "ml").length / people.length;
    expect(share).toBeGreaterThan(0.35);
    expect(share).toBeLessThan(0.65);
    expect((await build()).ranker).toBe("rules");
  });
});
