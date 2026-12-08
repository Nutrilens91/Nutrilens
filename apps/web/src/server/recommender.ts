import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { rankByScore, type Eligible, type EligibleResult } from "@nutrilens/rules";
import { config } from "./config";
import type { Features } from "./rec-features";

/**
 * The client of the recommender service (services/recommender; docs/recommender.md).
 *
 * It always has an answer: the model's order when the service gave a valid one, the rule order
 * otherwise. The service is never trusted. Its reply must name exactly the candidates it was
 * sent, each once, or it is thrown away; and whatever order comes back, present() in
 * packages/rules only ever offers products the rules engine made eligible.
 *
 * Integrity rule (loophole C1): like the rule sort, this module sees products only. It imports
 * nothing about offers, prices or partners (ESLint enforces it).
 */

/** The service takes at most this many candidates in one request. */
export const MAX_RANKED = 100;

const RankReply = z.object({
  model: z.string().min(1).max(60),
  ranked: z
    .array(
      z.object({
        id: z.string().max(80),
        score: z.number(),
        top_features: z.array(z.string().max(40)).max(5),
      }),
    )
    .max(MAX_RANKED),
});

/**
 * After this many failures in a row (down, slow, erroring) the service isn't asked for a while:
 * a result must not wait out the timeout every time while the service is away.
 */
export const BREAK_AFTER = 5;
export const BREAK_MS = 30_000;
const g = globalThis as unknown as { __nlRecBreaker?: { failures: number; until: number } };
const breaker = (g.__nlRecBreaker ??= { failures: 0, until: 0 });
/** Tests only. */
export function resetRecommenderBreaker(): void {
  breaker.failures = 0;
  breaker.until = 0;
}

export type RankerMode = "rules" | "ml";
export type Fallback = "timeout" | "invalid" | "error";

export interface Ordered {
  ordered: Eligible[];
  /** "rules", or the model version that ordered them. */
  ranker: string;
  /** The model's strongest reasons per candidate id (feature names), for rec-reasons.ts. */
  top: Map<string, string[]>;
  /** Set when the service was asked and its answer couldn't be used. */
  fallback?: Fallback;
}

export interface RankContext {
  scanned: { id: string; kind: string };
  conditions: readonly string[];
  /** The person's last saved or eaten product ids, newest first. Empty for guests. */
  history: readonly string[];
  features: (e: Eligible) => Features;
}

/**
 * Which ranker this person gets. "ab": signed-in people are split in two by a hash of their id,
 * so one person always gets the same half; guests get the rule sort.
 */
export function rankerModeFor(userId: string | null): RankerMode {
  const mode = config.recommender;
  if (mode === "rules" || mode === "ml") return mode;
  if (!userId) return "rules";
  return createHash("sha256").update(`rec-ab:${userId}`).digest()[0]! % 2 === 0 ? "ml" : "rules";
}

export async function orderEligible(result: EligibleResult, mode: RankerMode, ctx: RankContext): Promise<Ordered> {
  const byRule = rankByScore(result.eligible);
  const rules = (fallback?: Fallback): Ordered => ({ ordered: byRule, ranker: "rules", top: new Map(), ...(fallback ? { fallback } : {}) });
  // A failure of the service itself counts towards the pause; an answer, even a wrong one, ends the count.
  const failed = (fallback: Fallback): Ordered => {
    if (fallback === "invalid") breaker.failures = 0;
    else if (++breaker.failures >= BREAK_AFTER) {
      breaker.failures = 0;
      breaker.until = Date.now() + BREAK_MS;
    }
    return rules(fallback);
  };
  // One candidate has only one order.
  if (mode !== "ml" || byRule.length < 2) return rules();
  if (!config.recommenderUrl || !config.recommenderSecret) return rules("error");
  if (Date.now() < breaker.until) return rules("error");

  // More than the service takes: it orders the best by rule, the rest keep the rule order after them.
  const sent = byRule.slice(0, MAX_RANKED);
  const rest = byRule.slice(MAX_RANKED);
  const body = {
    scanned: ctx.scanned,
    profile: { conditions: [...ctx.conditions].slice(0, 24) },
    history: [...ctx.history].slice(0, 50),
    candidates: sent.map((e) => ({ id: e.product.id, features: ctx.features(e) })),
  };

  let res: Response;
  try {
    res = await fetch(`${config.recommenderUrl}/rank`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${config.recommenderSecret}` },
      body: JSON.stringify(body),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(config.recommenderTimeoutMs),
    });
  } catch (e) {
    const name = (e as { name?: string } | null)?.name;
    return failed(name === "TimeoutError" || name === "AbortError" ? "timeout" : "error");
  }
  if (!res.ok) return failed("error");

  let reply: z.infer<typeof RankReply>;
  try {
    const parsed = RankReply.safeParse(await res.json());
    if (!parsed.success) return failed("invalid");
    reply = parsed.data;
  } catch (e) {
    // The body was cut off by the timeout, or it isn't JSON.
    const name = (e as { name?: string } | null)?.name;
    return failed(name === "TimeoutError" || name === "AbortError" ? "timeout" : "invalid");
  }

  // Never trust the service: the answer must be the same set, each id once.
  const byId = new Map(sent.map((e) => [e.product.id, e]));
  const ordered: Eligible[] = [];
  for (const r of reply.ranked) {
    const e = byId.get(r.id);
    if (!e) return failed("invalid");
    byId.delete(r.id);
    ordered.push(e);
  }
  if (byId.size) return failed("invalid");
  breaker.failures = 0;
  return { ordered: [...ordered, ...rest], ranker: reply.model, top: new Map(reply.ranked.map((r) => [r.id, r.top_features])) };
}
