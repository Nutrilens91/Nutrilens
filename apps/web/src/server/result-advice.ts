import "server-only";
import { assess, CONDITION_NAMES, dailyTargets, dayAmount, joinPrecautions, matchLabel, parseIngredients, SENSITIVITY_NAMES, TRACKED_NAME, type Evidence, type HealthNeeds } from "@nutrilens/rules";
import { aboutPerson } from "@/lib/about-person";
import type { CatalogueProduct, ResultSnapshot } from "@/lib/catalogue-types";
import type { Research } from "@/lib/estimate";
import { adviceInput, adviserOn, advisePack, adviseResult, withOnline, type Advice, type AdviceInput } from "./ai-advice";
import type { AskInput, AskOther } from "./ask";
import { getMyScan, liveResult, myAiConsent, needsOf, resultForPerson, type Person } from "./dal";
import { logsFromLastHours, weekReport } from "./food-tracking";
import { provisionalProduct } from "./label-check";
import type { LogEntry } from "./log";
import { dayContext, type DayContext } from "./personal-context";
import { getActiveRules } from "./rules-store";
import { PRODUCT_ID_RE, UUID_RE } from "./snapshots";
import type { Session } from "./session";

/**
 * Whether a result page gets advice written by AI, and the advice itself (as a promise: the page
 * streams it in under the verdict, never waiting for it).
 * - "on": the adviser is configured and the person ticked "Write advice for me with AI".
 *   mode "day": the rules gave this product a rating with a day verdict, and the advice is what
 *   to do with it today. mode "pack": the rules gave no day verdict (Not enough data, under
 *   review, Not rated, Not suitable) and the person's profile has something to watch for, so the
 *   advice is a guide to the pack in their hand (owner's decision, 2026-12-26).
 * - "offer": everything but the tick. The page says what turning it on would send.
 * - "off": the adviser isn't configured (`ask` is then false), or there is no day verdict and
 *   nothing on the profile to write a pack guide from.
 */
export type ResultAdvice = ({ state: "on"; mode: "day" | "pack"; advice: Promise<Advice | null>; input: AdviceInput } | { state: "offer" } | { state: "off" }) & {
  /** "Ask about this product" is offered: the adviser is configured and the person ticked the box, whatever the rating. */
  ask: boolean;
};

export function advisable(snap: ResultSnapshot, ctx: DayContext | null): boolean {
  const a = snap.assessment;
  return !!ctx && (a.status === "scored" || a.status === "caution") && !a.underReview;
}

/** The profile names a condition, an allergy, an intolerance or a word to avoid. */
export function hasRestrictions(needs: HealthNeeds): boolean {
  return needs.conditions.length > 0 || needs.sensitivities.length > 0 || (needs.customAvoid?.length ?? 0) > 0;
}

export async function resultAdvice(
  session: Session,
  args: { snap: ResultSnapshot; ctx: DayContext | null; needs: HealthNeeds; who: string | null; recent: readonly LogEntry[]; now?: Date; /** What the web says about the product, on its way: the advice waits for it. */ research?: Promise<Research | null> },
): Promise<ResultAdvice> {
  if (!adviserOn()) return { state: "off", ask: false };
  const consent = await myAiConsent(session);
  const day = advisable(args.snap, args.ctx);
  if (!consent) return { state: "offer", ask: false };
  if (!day && !hasRestrictions(args.needs)) return { state: "off", ask: true };
  const input = adviceInput({ snap: args.snap, ctx: day ? args.ctx : null, needs: args.needs, who: args.who, week: weekReport(args.recent, args.needs, args.now) });
  const write = day ? adviseResult : advisePack;
  const advice = args.research ? args.research.then((r) => write(withOnline(input, r))) : write(input);
  return { state: "on", mode: day ? "day" : "pack", advice, input, ask: true };
}

// ---------------------------------------------------------------- "Ask about this product"

/**
 * Which result a question is about: a stored scan, a live product, or a pack NutriLens has no
 * record of (`unlisted`), for the account holder or one of their people.
 */
export interface AskTarget {
  scanId?: string;
  productId?: string;
  /** Not in NutriLens. `what`: the shopper's own words for it ("instant noodles"), if they gave any. */
  unlisted?: { what: string | null };
  personId?: string | null;
}

/** What the shopper calls a product NutriLens doesn't have: one short line. Null otherwise. */
export function parseWhat(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const t = input.replace(/[\u0000-\u001f\u007f<>]+/g, " ").replace(/\s+/g, " ").trim();
  return t.length >= 2 && t.length <= 80 ? t : null;
}

/** `scan`, `product`, `unlisted` and `for` as they arrive in a URL or a JSON body. Null when none is usable. */
export function parseAskTarget(o: Record<string, unknown>): AskTarget | null {
  const personId = typeof o.for === "string" && UUID_RE.test(o.for) ? o.for.toLowerCase() : null;
  if (typeof o.scan === "string" && UUID_RE.test(o.scan)) return { scanId: o.scan.toLowerCase(), personId };
  if (typeof o.product === "string" && PRODUCT_ID_RE.test(o.product)) return { productId: o.product, personId };
  if (o.unlisted === "1" || o.unlisted === true) return { unlisted: { what: parseWhat(o.what) }, personId };
  return null;
}

export interface AskContext {
  input: AskInput;
  productName: string;
  /** The result page this question came from. */
  back: string;
  who: string | null;
  personId: string | null;
  /** The rules gave a day verdict. Without one, the conversation starts from the pack. */
  rated: boolean;
  unlisted: boolean;
  /** The allergies, intolerances and avoid words the rules check a pack against, by name. */
  checkedFor: string[];
  /** The people the account shops for, to switch who the question is for. */
  people: { id: string; name: string }[];
}

/** A match on what the person must avoid, in any strength (as on the result page). */
const AVOID_HIT: ReadonlySet<Evidence["code"]> = new Set(["allergen", "custom_avoid", "intolerance", "trace", "possible"]);

/** The record with what the shopper read off the pack added to it: the rules then check both. */
function withPack(product: CatalogueProduct, says: string): CatalogueProduct {
  const read = parseIngredients(says);
  return {
    ...product,
    ingredients: [...product.ingredients, ...read.items.map((i) => i.text)],
    allergyAdvice: [product.allergyAdvice, read.advice].filter(Boolean).join(". "),
    mayContain: joinPrecautions(product.mayContain, read.mayContain),
    // The shopper's reading, not a checked record.
    allergensReviewed: false,
  };
}

/** A product NutriLens has no record of, as far as the rules can know it: its name and whatever was read off the pack. */
function unlistedProduct(what: string | null, says: string | null): CatalogueProduct {
  const name = what ?? "A product NutriLens doesn't have";
  const built = provisionalProduct({ name, brand: "Not known", ...(says ? { ingredientsText: says } : {}) });
  const product = built.ok ? built.product : (provisionalProduct({ name, brand: "Not known" }) as { ok: true; product: CatalogueProduct }).product;
  return { ...product, id: "unlisted", categoryName: "Not known", notes: [] };
}

const avoidNames = (needs: HealthNeeds) => [...needs.sensitivities.map((x) => SENSITIVITY_NAMES[x] ?? x), ...(needs.customAvoid ?? [])];

/** The other people on the account, each with the rules engine's own result for this product. */
async function others(product: CatalogueProduct, people: readonly Person[], except: string | null, opts: { unlisted: boolean; pack: boolean }): Promise<AskOther[]> {
  const rules = await getActiveRules();
  return people
    .filter((p) => p.id !== except)
    .map((p) => {
      const a = assess(product, p.needs, rules);
      const targets = dailyTargets(p.needs);
      return {
        name: p.name,
        age: p.needs.about?.age ?? null,
        conditions: p.needs.conditions.map((c) => CONDITION_NAMES[c] ?? c),
        avoids: avoidNames(p.needs),
        limits: targets.applies ? targets.list.map((t) => ({ nutrient: TRACKED_NAME[t.nutrient], perDay: dayAmount(t.nutrient, t.amount) })) : [],
        rating: opts.unlisted && !opts.pack ? { label: NOT_LISTED.label, reasons: [NOT_LISTED.reason] } : { label: matchLabel(a), reasons: a.evidence.slice(0, 5).map((e) => e.text) },
        ...(opts.pack ? { packMatched: a.evidence.filter((e) => AVOID_HIT.has(e.code)).map((e) => aboutPerson(e.text, p.name)) } : {}),
      };
    });
}

const NOT_LISTED = { label: "Not in NutriLens", reason: "NutriLens has no record of this product, so nothing about it has been checked." } as const;

/**
 * Everything a follow-up question is answered from: the same facts as the adviser, for the same
 * result, plus the other people on the account. Null when the result isn't this person's or
 * doesn't exist (someone else's scan id reads the same as none).
 *
 * `pack`: what the shopper read off the pack in their hand. The rules engine checks those words
 * against each person's allergies, intolerances and avoid words here, before any model sees them:
 * what it finds travels as `pack.matched`, and the page shows it whatever the model writes.
 */
export async function askContext(session: Session, target: AskTarget, opts: { now?: Date; pack?: string | null } = {}): Promise<AskContext | null> {
  const now = opts.now ?? new Date();
  const says = opts.pack ?? null;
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
  } else if (target.unlisted) {
    back = "/scan";
  } else return null;
  if (!snap && !target.unlisted) return null;

  const rules = await getActiveRules();
  // What the rules check: the record (or, with none, a blank one) plus the shopper's reading.
  const read = snap ? (says ? withPack(snap.product, says) : snap.product) : unlistedProduct(target.unlisted!.what, says);
  // Shown above the answer: for one of their people, said about that person by name.
  const matched = says ? assess(read, who.needs, rules).evidence.filter((e) => AVOID_HIT.has(e.code)).map((e) => aboutPerson(e.text, who.who)) : [];

  const recent = await logsFromLastHours(session, 8 * 24, who.personId);
  let base: AdviceInput;
  let rated = false;
  if (snap) {
    const ctx = dayContext(snap.product, who.needs, recent, { now, who: who.who, personId: who.personId });
    rated = advisable(snap, ctx);
    base = adviceInput({ snap, ctx: rated ? ctx : null, needs: who.needs, who: who.who, week: weekReport(recent, who.needs, now) });
  } else {
    const assessment = assess(read, who.needs, rules);
    const blank = { product: read, assessment, generalScore: null, alternatives: [] } as unknown as ResultSnapshot;
    base = adviceInput({ snap: blank, ctx: null, needs: who.needs, who: who.who, week: weekReport(recent, who.needs, now) });
    // With nothing read off the pack there is no result at all; with something, the rules' own words about it.
    base = { ...base, rating: says ? { ...base.rating, reasons: [{ kind: "data", text: "Read off the pack by the shopper. NutriLens has no record of this product." }, ...base.rating.reasons] } : { label: NOT_LISTED.label, personal: false, score: null, reasons: [{ kind: "data", text: NOT_LISTED.reason }] } };
  }
  return {
    input: {
      ...base,
      ...(says ? { pack: { says, matched } } : {}),
      others: await others(read, who.people, who.personId, { unlisted: !snap, pack: !!says }),
    },
    productName: snap ? snap.product.name : (target.unlisted!.what ?? "a product NutriLens doesn't have"),
    back: who.personId && snap ? `${back}?for=${who.personId}` : back,
    who: who.who,
    personId: who.personId,
    rated,
    unlisted: !snap,
    checkedFor: avoidNames(who.needs),
    people: who.people.map((p) => ({ id: p.id, name: p.name })),
  };
}

/** The pack guide for a product NutriLens has no record of (the Ask page opens with it). Null when there is nothing on the profile to write it from. */
export function unlistedGuide(ctx: AskContext, research?: Promise<Research | null>): Promise<Advice | null> | null {
  if (!ctx.unlisted || !adviserOn()) return null;
  if (!ctx.input.person.conditions.length && !ctx.input.person.avoids.length) return null;
  // The guide is for the kind of product, before anything is read off the pack.
  const { others, pack, ...input } = ctx.input;
  void others;
  void pack;
  return research ? research.then((r) => advisePack(withOnline(input, r))) : advisePack(input);
}
