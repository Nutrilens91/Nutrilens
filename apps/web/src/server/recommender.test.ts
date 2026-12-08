import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CONDITIONS, eligible, present, rankByScore, type Eligible, type HealthNeeds, type Product } from "@nutrilens/rules";
import { recommenderConfigProblems } from "./config";
import { extraReason, REC_REASON_TEXTS, type ReasonFacts } from "@/lib/rec-reasons";
import { FEATURE_NAMES, featuresFor, processingLevel } from "./rec-features";
import { BREAK_AFTER, MAX_RANKED, orderEligible, rankerModeFor, resetRecommenderBreaker, type RankContext } from "./recommender";

/**
 * The recommender client (ML recommender guide, Procedure 7), against a local stand-in for the
 * service. Whatever the service does, the answer is the service's order of exactly the eligible
 * set, or the rule order.
 */

const product = (o: Partial<Product>): Product => ({
  id: "p",
  name: "Test product",
  brand: "Test",
  categoryId: "test",
  categoryName: "Test",
  kind: "food",
  packSize: 100,
  verified: true,
  completeness: 6,
  ingredients: ["Rice"],
  mayContain: "",
  nutr: { energy_kcal: 100, fat_g: 1, saturates_g: 0.5, sugars_g: 1, salt_g: 0.1 },
  ...o,
});
const NONE = { conditions: [], sensitivities: [], customAvoid: [] } as unknown as HealthNeeds;
const POOR = { energy_kcal: 480, fat_g: 25, saturates_g: 12, sugars_g: 30, salt_g: 2 };
const scanned = product({ id: "s", nutr: POOR });
// Different scores, so the rule order is a, b, c, d.
const pool = [
  product({ id: "a" }),
  product({ id: "b", nutr: { energy_kcal: 200, fat_g: 4, saturates_g: 2, sugars_g: 6, salt_g: 0.4 } }),
  product({ id: "c", nutr: { energy_kcal: 250, fat_g: 8, saturates_g: 3, sugars_g: 9, salt_g: 0.7 } }),
  product({ id: "d", nutr: { energy_kcal: 300, fat_g: 10, saturates_g: 3, sugars_g: 10, salt_g: 0.8 } }),
];
const gate = eligible(scanned, pool, NONE);
const ruleOrder = rankByScore(gate.eligible).map((e) => e.product.id);
const ctx: RankContext = {
  scanned: { id: scanned.id, kind: scanned.kind },
  conditions: [],
  history: ["h1"],
  features: (e: Eligible) => featuresFor(scanned, gate.base, null, e, []),
};
const ids = (o: { ordered: Eligible[] }) => o.ordered.map((e) => e.product.id);

type Handler = (req: IncomingMessage, res: ServerResponse, body: string) => void;
let server: Server;
let handler: Handler;
let calls: { url: string; auth: string; body: string }[] = [];
const SECRET = "test-recommender-secret-0123456789abcdef";

const reply = (ranked: string[], model = "ranker-test.1"): Handler => (_req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ model, ranked: ranked.map((id, i) => ({ id, score: 1 - i / 10, top_features: ["has_nafdac"] })) }));
};

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      calls.push({ url: req.url ?? "", auth: req.headers.authorization ?? "", body });
      handler(req, res, body);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetRecommenderBreaker();
  calls = [];
});

function pointAtService(mode = "ml", timeoutMs = "400") {
  vi.stubEnv("RECOMMENDER", mode);
  vi.stubEnv("RECOMMENDER_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  vi.stubEnv("RECOMMENDER_SECRET", SECRET);
  vi.stubEnv("RECOMMENDER_TIMEOUT_MS", timeoutMs);
}

describe("the rule order is the answer whenever the service's can't be used", () => {
  it("the scanned product has different scores for each candidate (the fixture is what the tests assume)", () => {
    expect(ruleOrder).toEqual(["a", "b", "c", "d"]);
  });

  it("service down", async () => {
    vi.stubEnv("RECOMMENDER", "ml");
    vi.stubEnv("RECOMMENDER_URL", "http://127.0.0.1:1");
    vi.stubEnv("RECOMMENDER_SECRET", SECRET);
    const o = await orderEligible(gate, "ml", ctx);
    expect(ids(o)).toEqual(ruleOrder);
    expect(o).toMatchObject({ ranker: "rules", fallback: "error" });
  });

  it("after several failures in a row the service is left alone for a while", async () => {
    pointAtService();
    handler = (_req, res) => void res.writeHead(500).end("{}");
    for (let i = 0; i < BREAK_AFTER; i++) await orderEligible(gate, "ml", ctx);
    const before = calls.length;
    handler = reply(["d", "c", "b", "a"]);
    const o = await orderEligible(gate, "ml", ctx);
    expect(calls.length).toBe(before);
    expect(ids(o)).toEqual(ruleOrder);
    expect(o).toMatchObject({ ranker: "rules", fallback: "error" });
    resetRecommenderBreaker();
    expect((await orderEligible(gate, "ml", ctx)).ranker).not.toBe("rules");
  });

  it("slow past the timeout", async () => {
    pointAtService("ml", "60");
    handler = (_req, res) => void setTimeout(() => reply(["d", "c", "b", "a"])(_req, res, ""), 400);
    const started = Date.now();
    const o = await orderEligible(gate, "ml", ctx);
    expect(Date.now() - started).toBeLessThan(350);
    expect(ids(o)).toEqual(ruleOrder);
    expect(o).toMatchObject({ ranker: "rules", fallback: "timeout" });
  });

  it("answering 500, 401 or 422", async () => {
    for (const status of [500, 401, 422]) {
      pointAtService();
      handler = (_req, res) => void res.writeHead(status).end("{}");
      const o = await orderEligible(gate, "ml", ctx);
      expect(ids(o)).toEqual(ruleOrder);
      expect(o).toMatchObject({ ranker: "rules", fallback: "error" });
    }
  });

  it("a reply with an extra id, a missing id, a duplicate id, an unknown id or invalid JSON", async () => {
    const bad: Handler[] = [
      reply(["d", "c", "b", "a", "x"]),
      reply(["d", "c", "b"]),
      reply(["d", "c", "b", "a", "a"]),
      reply(["d", "c", "b", "b"]),
      reply(["d", "c", "b", "not-eligible"]),
      reply([]),
      (_req, res) => void res.writeHead(200, { "content-type": "application/json" }).end("{not json"),
      (_req, res) => void res.writeHead(200).end(JSON.stringify({ ranked: [] })),
      (_req, res) => void res.writeHead(200).end(JSON.stringify({ model: "m", ranked: "abcd" })),
      (_req, res) => void res.writeHead(200).end(JSON.stringify({ model: "m", ranked: [{ id: "a" }] })),
      (_req, res) => void res.writeHead(200).end("null"),
    ];
    for (const h of bad) {
      pointAtService();
      handler = h;
      const o = await orderEligible(gate, "ml", ctx);
      expect(ids(o)).toEqual(ruleOrder);
      expect(o).toMatchObject({ ranker: "rules", fallback: "invalid" });
    }
  });

  it("a redirect is not followed", async () => {
    pointAtService();
    handler = (_req, res) => void res.writeHead(307, { location: "http://127.0.0.1:1/rank" }).end();
    const o = await orderEligible(gate, "ml", ctx);
    expect(o).toMatchObject({ ranker: "rules", fallback: "error" });
  });

  it("ml asked for but no address or secret: no call, the rule order", async () => {
    vi.stubEnv("RECOMMENDER", "ml");
    vi.stubEnv("RECOMMENDER_URL", "");
    const o = await orderEligible(gate, "ml", ctx);
    expect(o).toMatchObject({ ranker: "rules", fallback: "error" });
    expect(ids(o)).toEqual(ruleOrder);
  });
});

describe("a valid reply", () => {
  it("the service's order is returned, with its model version and reasons", async () => {
    pointAtService();
    handler = reply(["d", "b", "a", "c"]);
    const o = await orderEligible(gate, "ml", ctx);
    expect(ids(o)).toEqual(["d", "b", "a", "c"]);
    expect(o.ranker).toBe("ranker-test.1");
    expect(o.fallback).toBeUndefined();
    expect(o.top.get("d")).toEqual(["has_nafdac"]);
  });

  it("sends the bearer token, the eligible ids and exactly the named features; no user id, allergy or avoid-word", async () => {
    pointAtService();
    handler = reply(["a", "b", "c", "d"]);
    await orderEligible(gate, "ml", { ...ctx, conditions: ["diabetes"] });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("/rank");
    expect(calls[0]!.auth).toBe(`Bearer ${SECRET}`);
    const body = JSON.parse(calls[0]!.body);
    expect(Object.keys(body).sort()).toEqual(["candidates", "history", "profile", "scanned"]);
    expect(body.scanned).toEqual({ id: "s", kind: "food" });
    expect(body.profile).toEqual({ conditions: ["diabetes"] });
    expect(body.history).toEqual(["h1"]);
    expect(body.candidates.map((c: { id: string }) => c.id)).toEqual(ruleOrder);
    for (const c of body.candidates) expect(Object.keys(c.features)).toEqual([...FEATURE_NAMES]);
  });

  it("what comes back still goes through present(): only eligible products are offered", async () => {
    pointAtService();
    handler = reply(["d", "c", "b", "a"]);
    const o = await orderEligible(gate, "ml", ctx);
    const rec = present(scanned, gate, o.ordered, NONE);
    expect(rec.verified.map((a) => a.product.id)).toEqual(["d", "c", "b"]);
  });

  it("more candidates than the service takes: it orders the first 100 by rule, the rest follow in rule order", async () => {
    const many = Array.from({ length: MAX_RANKED + 5 }, (_, i) => product({ id: `m${String(i).padStart(3, "0")}` }));
    const big = eligible(scanned, many, NONE);
    const byRule = rankByScore(big.eligible).map((e) => e.product.id);
    pointAtService();
    handler = (_req, res, body) => {
      const sent = (JSON.parse(body).candidates as { id: string }[]).map((c) => c.id);
      reply([...sent].reverse())(_req, res, "");
    };
    const o = await orderEligible(big, "ml", { ...ctx, features: (e) => featuresFor(scanned, big.base, null, e, []) });
    expect(JSON.parse(calls[0]!.body).candidates).toHaveLength(MAX_RANKED);
    expect(ids(o)).toEqual([...byRule.slice(0, MAX_RANKED).reverse(), ...byRule.slice(MAX_RANKED)]);
    expect(new Set(ids(o)).size).toBe(MAX_RANKED + 5);
  });
});

describe("no network call is made", () => {
  it("RECOMMENDER=rules or unset", async () => {
    for (const mode of ["rules", "", "nonsense"]) {
      pointAtService(mode);
      handler = reply(["d", "c", "b", "a"]);
      expect(rankerModeFor("11111111-1111-4111-8111-111111111111")).toBe("rules");
      const o = await orderEligible(gate, rankerModeFor(null), ctx);
      expect(ids(o)).toEqual(ruleOrder);
      expect(o).toEqual({ ordered: o.ordered, ranker: "rules", top: new Map() });
    }
    expect(calls).toEqual([]);
  });

  it("fewer than two candidates", async () => {
    pointAtService();
    handler = reply(["a"]);
    const one = eligible(scanned, [pool[0]!], NONE);
    expect(ids(await orderEligible(one, "ml", ctx))).toEqual(["a"]);
    expect(ids(await orderEligible(eligible(scanned, [], NONE), "ml", ctx))).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe("RECOMMENDER=ab", () => {
  it("splits signed-in people in two by their id, always the same half; guests get the rules", () => {
    vi.stubEnv("RECOMMENDER", "ab");
    expect(rankerModeFor(null)).toBe("rules");
    const users = Array.from({ length: 400 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    const modes = users.map(rankerModeFor);
    expect(users.map(rankerModeFor)).toEqual(modes);
    const ml = modes.filter((m) => m === "ml").length;
    expect(ml).toBeGreaterThan(150);
    expect(ml).toBeLessThan(250);
  });
});

describe("configuration", () => {
  it("ml or ab needs an https address (or this machine) and a 32-character secret", () => {
    expect(recommenderConfigProblems({})).toEqual([]);
    expect(recommenderConfigProblems({ RECOMMENDER: "rules" })).toEqual([]);
    expect(recommenderConfigProblems({ RECOMMENDER: "ml" })).toHaveLength(2);
    expect(recommenderConfigProblems({ RECOMMENDER: "ab", RECOMMENDER_URL: "http://rec.example.com", RECOMMENDER_SECRET: SECRET })).toHaveLength(1);
    expect(recommenderConfigProblems({ RECOMMENDER: "ml", RECOMMENDER_URL: "https://rec.example.com", RECOMMENDER_SECRET: "short" })).toHaveLength(1);
    expect(recommenderConfigProblems({ RECOMMENDER: "ml", RECOMMENDER_URL: "https://rec.example.com", RECOMMENDER_SECRET: SECRET })).toEqual([]);
    expect(recommenderConfigProblems({ RECOMMENDER: "ml", RECOMMENDER_URL: "http://localhost:8100", RECOMMENDER_SECRET: SECRET })).toEqual([]);
  });
});

describe("the feature builder", () => {
  it("matches services/recommender/feature-names.json, in order (the Python service tests the same file)", () => {
    const file = fileURLToPath(new URL("../../../../services/recommender/feature-names.json", import.meta.url));
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([...FEATURE_NAMES]);
  });

  it("returns exactly the named features, every one a number or null", () => {
    const f = featuresFor(scanned, gate.base, 40, gate.eligible[0]!, ["diabetes"]);
    expect(Object.keys(f)).toEqual([...FEATURE_NAMES]);
    for (const v of Object.values(f)) expect(v === null || Number.isFinite(v)).toBe(true);
    expect(FEATURE_NAMES).toHaveLength(23 + CONDITIONS.length);
  });

  it("has no feature for an allergy, an intolerance or an avoid-word", () => {
    const withAllergy = { conditions: ["diabetes"], sensitivities: ["peanut", "lactose"], customAvoid: ["palm oil"] } as unknown as HealthNeeds;
    const g = eligible(scanned, pool, withAllergy);
    const f = featuresFor(scanned, g.base, null, g.eligible[0]!, withAllergy.conditions);
    expect(JSON.stringify(f)).not.toMatch(/peanut|lactose|palm/i);
    expect(FEATURE_NAMES.join(" ")).not.toMatch(/peanut|milk|gluten|lactose|allerg|avoid|sensitiv/i);
    expect(f.cond_diabetes).toBe(1);
    expect(f.cond_hypertension).toBe(0);
  });

  it("computes the comparisons the way the page states them", () => {
    const base = { ...scanned, brand: "Acme", packSize: 200, fibre_g: 1, processingGrade: "Ultra-processed" };
    const cand = product({ id: "a", brand: "ACME ", packSize: 100, fibre_g: 4, nutr: { energy_kcal: 100, fat_g: 1, saturates_g: 0.5, sugars_g: 1, salt_g: 0.5 } });
    const g = eligible(base, [{ ...cand, nafdac: "A1-1234", processingGrade: "Processed", origin: "nigeria" } as Product], NONE);
    const e = g.eligible[0]!;
    const f = featuresFor(base, g.base, 30, e, [], { similarity: new Map([["a", 0.82]]), demand: new Map([["a", 9]]), saves: new Map() });
    expect(f).toMatchObject({
      cand_score: e.assessment.score,
      score_delta: e.assessment.score! - g.base.score!,
      general_delta: e.general! - 30,
      sugar_delta: 29,
      salt_delta: 1.5,
      saturates_delta: 11.5,
      energy_delta: 380,
      fibre_delta: 3,
      similarity: 0.82,
      same_category: 1,
      same_brand: 1,
      pack_ratio: 0.5,
      verified: 1,
      completeness: 6,
      has_nafdac: 1,
      origin_nigeria: 1,
      cand_processing: 3,
      processing_delta: 1,
      saves_log: 0,
    });
    expect(f.demand_30d_log).toBeCloseTo(Math.log1p(9), 3);
    // Not on record stays unknown: it is never turned into a zero.
    const bare = featuresFor(base, g.base, null, { ...e, product: product({ id: "a", nutr: { ...cand.nutr, sugars_g: null } }) }, []);
    expect(bare).toMatchObject({ sugar_delta: null, similarity: null, cand_processing: null, processing_delta: null, has_nafdac: 0, origin_nigeria: 0 });
  });

  it("reads Foodinfo's processing grades", () => {
    expect(["Unprocessed", "Minimally processed", "Processed", "Ultra-processed", "ultra processed", "", null, "Group X"].map(processingLevel)).toEqual([1, 2, 3, 4, 4, null, null, null]);
  });
});

describe("the reason a learned ranking may add", () => {
  const facts: ReasonFacts = { similarity: 0.9, similarityFloor: 0.7, candidateProcessing: 3, scannedProcessing: 4, hasNafdac: true, demand30d: 50, hasHistory: true };
  it("comes from the fixed list, only when the fact is true", () => {
    expect(extraReason(["similarity"], facts)).toBe("Close to what you scanned");
    expect(extraReason(["similarity"], { ...facts, similarity: 0.5 })).toBeNull();
    expect(extraReason(["similarity"], { ...facts, similarityFloor: null })).toBeNull();
    expect(extraReason(["processing_delta"], facts)).toBe("Less processed");
    expect(extraReason(["processing_delta"], { ...facts, candidateProcessing: 4 })).toBeNull();
    expect(extraReason(["processing_delta"], { ...facts, scannedProcessing: null })).toBeNull();
    expect(extraReason(["has_nafdac"], { ...facts, hasNafdac: false })).toBeNull();
    expect(extraReason(["demand_30d_log"], { ...facts, demand30d: 19 })).toBeNull();
    expect(extraReason(["taste_score"], { ...facts, hasHistory: false })).toBeNull();
  });
  it("is at most one, the first that holds, and never a sentence of the model's own", () => {
    expect(extraReason(["has_nafdac", "similarity"], { ...facts, hasNafdac: false })).toBe("Close to what you scanned");
    expect(extraReason(["score_delta", "cand_score", "constructor", "__proto__", "<b>Buy now</b>"], facts)).toBeNull();
    expect(extraReason(["has_nafdac"], facts, ["NAFDAC number on record"])).toBeNull();
    for (const name of ["similarity", "processing_delta", "has_nafdac", "demand_30d_log", "taste_score"]) expect(REC_REASON_TEXTS).toContain(extraReason([name], facts));
    for (const t of REC_REASON_TEXTS) expect(t).not.toMatch(/\d/);
  });
});
