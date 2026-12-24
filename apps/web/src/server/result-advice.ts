import "server-only";
import { assess, CONDITION_NAMES, dailyTargets, dayAmount, matchLabel, SENSITIVITY_NAMES, TRACKED_NAME, type HealthNeeds } from "@nutrilens/rules";
import type { ResultSnapshot } from "@/lib/catalogue-types";
import { adviceInput, adviserOn, adviseResult, type Advice, type AdviceInput } from "./ai-advice";
import type { AskInput, AskOther } from "./ask";
import { getMyScan, liveResult, myAiConsent, needsOf, resultForPerson, type Person } from "./dal";
import { logsFromLastHours, weekReport } from "./food-tracking";
import type { LogEntry } from "./log";
import { dayContext, type DayContext } from "./personal-context";
import { getActiveRules } from "./rules-store";
import { PRODUCT_ID_RE, UUID_RE } from "./snapshots";
import type { Session } from "./session";

/**
 * Whether a result page gets advice written by AI, and the advice itself (as a promise: the page
 * streams it in under the verdict, never waiting for it).
 * - "on": the adviser is configured, the person ticked "Write advice for me with AI", and the
 *   rules gave this product a rating with a day verdict to advise on.
 * - "offer": everything but the tick. The page says what turning it on would send.
 * - "off": the adviser isn't configured, or there is nothing to advise on (Not suitable, Not
 *   enough data, Not rated: the rules' own words are the whole answer there).
 */
export type ResultAdvice = ({ state: "on"; advice: Promise<Advice | null>; input: AdviceInput } | { state: "offer" } | { state: "off" }) & {
  /** "Ask about this product" is offered: the adviser is configured and the person ticked the box, whatever the rating. */
  ask: boolean;
};

export function advisable(snap: ResultSnapshot, ctx: DayContext | null): boolean {
  const a = snap.assessment;
  return !!ctx && (a.status === "scored" || a.status === "caution") && !a.underReview;
}

export async function resultAdvice(
  session: Session,
  args: { snap: ResultSnapshot; ctx: DayContext | null; needs: HealthNeeds; who: string | null; recent: readonly LogEntry[]; now?: Date },
): Promise<ResultAdvice> {
  if (!adviserOn()) return { state: "off", ask: false };
  const consent = await myAiConsent(session);
  if (!advisable(args.snap, args.ctx)) return { state: "off", ask: consent };
  if (!consent) return { state: "offer", ask: false };
  const input = adviceInput({ snap: args.snap, ctx: args.ctx, needs: args.needs, who: args.who, week: weekReport(args.recent, args.needs, args.now) });
  return { state: "on", advice: adviseResult(input), input, ask: true };
}

// ---------------------------------------------------------------- "Ask about this product"

/** Which result a question is about: a stored scan or a live product, for the account holder or one of their people. */
export interface AskTarget {
  scanId?: string;
  productId?: string;
  personId?: string | null;
}

/** `scan`, `product` and `for` as they arrive in a URL or a JSON body. Null when neither id is usable. */
export function parseAskTarget(o: Record<string, unknown>): AskTarget | null {
  const personId = typeof o.for === "string" && UUID_RE.test(o.for) ? o.for.toLowerCase() : null;
  if (typeof o.scan === "string" && UUID_RE.test(o.scan)) return { scanId: o.scan.toLowerCase(), personId };
  if (typeof o.product === "string" && PRODUCT_ID_RE.test(o.product)) return { productId: o.product, personId };
  return null;
}

export interface AskContext {
  input: AskInput;
  productName: string;
  /** The result page this question came from. */
  back: string;
  who: string | null;
  personId: string | null;
}

/** The other people on the account, each with the rules engine's own result for this product. */
async function others(snap: ResultSnapshot, people: readonly Person[], except: string | null): Promise<AskOther[]> {
  const rules = await getActiveRules();
  return people
    .filter((p) => p.id !== except)
    .map((p) => {
      const a = assess(snap.product, p.needs, rules);
      const targets = dailyTargets(p.needs);
      return {
        name: p.name,
        age: p.needs.about?.age ?? null,
        conditions: p.needs.conditions.map((c) => CONDITION_NAMES[c] ?? c),
        avoids: [...p.needs.sensitivities.map((x) => SENSITIVITY_NAMES[x] ?? x), ...(p.needs.customAvoid ?? [])],
        limits: targets.applies ? targets.list.map((t) => ({ nutrient: TRACKED_NAME[t.nutrient], perDay: dayAmount(t.nutrient, t.amount) })) : [],
        rating: { label: matchLabel(a), reasons: a.evidence.slice(0, 5).map((e) => e.text) },
      };
    });
}

/**
 * Everything a follow-up question is answered from: the same facts as the adviser, for the same
 * result, plus the other people on the account. Null when the result isn't this person's or
 * doesn't exist (someone else's scan id reads the same as none).
 */
export async function askContext(session: Session, target: AskTarget, now = new Date()): Promise<AskContext | null> {
  const who = await needsOf(session, target.personId);
  let snap: ResultSnapshot | null = null;
  let back: string;
  if (target.scanId) {
    const scan = await getMyScan(session, target.scanId);
    if (!scan?.snapshot) return null;
    snap = who.personId ? await resultForPerson(session, scan.snapshot, who.needs) : scan.snapshot;
    back = `/scans/${scan.id}`;
  } else if (target.productId) {
    snap = await liveResult(session, target.productId, who.needs);
    back = `/result/${target.productId}`;
  } else return null;
  if (!snap) return null;
  const recent = await logsFromLastHours(session, 8 * 24, who.personId);
  const ctx = dayContext(snap.product, who.needs, recent, { now, who: who.who, personId: who.personId });
  const base = adviceInput({ snap, ctx: advisable(snap, ctx) ? ctx : null, needs: who.needs, who: who.who, week: weekReport(recent, who.needs, now) });
  return {
    input: { ...base, others: await others(snap, who.people, who.personId) },
    productName: snap.product.name,
    back: who.personId ? `${back}?for=${who.personId}` : back,
    who: who.who,
    personId: who.personId,
  };
}
