import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { CONDITION_NAMES, dayAmount, dayFit, matchLabel, SENSITIVITY_NAMES, TRACKED_NAME, type HealthNeeds, type IntakeReport } from "@nutrilens/rules";
import type { OptionBrief, ResultSnapshot } from "@/lib/catalogue-types";
import { askForJson } from "./ai";
import { config } from "./config";
import { explainInput, type ExplainInput } from "./explain";
import type { DayContext } from "./personal-context";
import { Lru } from "./result-cache";

/**
 * Advice written for one person about one product (personal nutrition AI plan, 2026-12-23):
 * "What I would do", why each better option suits them, and the ingredients they may not know.
 * Shown under the day verdict on every personal result, for people who ticked "Write advice for
 * me with AI" (the separate "ai_advice" consent, dal.ts).
 *
 * The rules decide, and the AI may add caution (owner's decision, 2026-12-24). The limits, what is
 * left of them today, the verdict, the allergy checks and which products may be offered all come
 * from the rules engine and are on the page with or without this. On top of that the model reviews
 * the label against the person's profile and may raise a concern the rules did not ("concerns",
 * shown as "AI review" under the verdict). It can only add: nothing it writes can upgrade a
 * verdict, remove a reason or clear an allergy stop, so a wrong answer can make a result more
 * careful and never less. What the model writes is checked before anyone sees it:
 * - a concern must name something that is on the label (an ingredient, the allergy advice or the
 *   "may contain" line), something the rules' own reasons don't already mention, and which of
 *   this person's own needs it clashes with (one of their conditions or avoids, their age or
 *   their goal): a warning about an allergen they never listed is dropped;
 * - every number must be one that is in the data it was given (no invented or re-worked values);
 * - an option it writes about must be one the rules engine offered, by id;
 * - an ingredient it explains must be on the product's ingredient list;
 * - no tip and no concern that passes means no advice at all, and the page shows its fixed tips instead.
 *
 * What is sent, and only with that consent: the product's label facts, the result and its
 * reasons, the person's health needs, age, sex, height, weight, goal and activity, their daily
 * limits, what they logged today, and the main sources in the past week's log. For someone the
 * account shops for: their first name. Never the account holder's name, email, phone or account.
 */

export interface AdviceInput {
  person: {
    /** First name of someone the account shops for; null for the account holder ("you"). */
    name: string | null;
    age: number | null;
    sex: string | null;
    heightCm: number | null;
    weightKg: number | null;
    goal: string | null;
    activity: string | null;
    conditions: string[];
    /** Allergies, intolerances and the person's own avoid words. */
    avoids: string[];
  };
  limits: { nutrient: string; perDay: string; personal: boolean; basis: string | null }[];
  /** The amount on the page when it opens, and what it does to the day (rules: dayfit.ts). */
  portion: {
    amount: string;
    verdict: "good" | "tight" | "over";
    headline: string;
    because: string;
    day: { nutrient: string; loggedToday: string; thisPortion: string; total: string; limit: string; over: boolean }[];
  } | null;
  /** The past 7 days of the log: only the limits passed or nearly reached, with what added most. */
  week: { nutrient: string; status: string; mainSources: { product: string; amount: string; times: number }[] }[];
  product: ExplainInput["product"] & { packSize: number | null; category: string };
  rating: ExplainInput["verdict"];
  options: { id: string; name: string; brand: string; score: number; reasons: string[]; kind: "checked" | "unchecked" | "near_match" | "swap" }[];
}

/** Something on the label the AI thinks clashes with this person's profile, beyond what the rules said. */
export interface AiConcern {
  /** The ingredient or label words it is about, as written on the label. */
  about: string;
  text: string;
  /** "avoid": the AI thinks this person should not have it. "caution": take care. */
  level: "caution" | "avoid";
}

export interface Advice {
  /** The AI's own review: concerns the rules did not raise. Usually empty. */
  concerns: AiConcern[];
  tips: { title: string; text: string }[];
  /** One sentence per option on why it suits this person, by product id. */
  options: Record<string, string>;
  ingredients: { name: string; text: string }[];
  model: string;
}

const GOAL = { lose: "lose weight", maintain: "stay the same weight", gain: "gain weight", muscle: "build muscle" } as const;
const ACTIVITY = { low: "mostly sitting", moderate: "on their feet much of the day", high: "very active" } as const;

/** At most this many options are sent and written about. */
const MAX_OPTIONS = 4;

export function adviceInput(args: { snap: ResultSnapshot; ctx: DayContext | null; needs: HealthNeeds; who: string | null; week?: IntakeReport | null }): AdviceInput {
  const { snap, ctx, needs, who } = args;
  const about = needs.about ?? {};
  const base = explainInput(snap.product, snap.assessment, snap.generalScore);
  const choice = ctx ? (ctx.choices.choices[ctx.choices.initial] ?? ctx.choices.choices[0]) : undefined;
  const fit = ctx && choice ? dayFit(ctx.per100, choice, ctx.targets, ctx.eaten, { who: who ?? undefined, poor: matchLabel(snap.assessment) === "Poor match", caution: snap.assessment.status === "caution", missing: ctx.missing }) : null;
  const unit = snap.product.kind === "drink" ? "ml" : "g";
  const option = (kind: AdviceInput["options"][number]["kind"]) => (o: OptionBrief) => ({ id: o.id, name: o.name, brand: o.brand, score: o.score, reasons: [...o.reasons, ...(o.shortfall ?? [])], kind });
  return {
    person: {
      name: who,
      age: about.age ?? null,
      sex: about.sex ?? null,
      heightCm: about.heightCm ?? null,
      weightKg: about.weightKg ?? null,
      goal: about.goal ? GOAL[about.goal] : null,
      activity: about.activity ? ACTIVITY[about.activity] : null,
      conditions: needs.conditions.map((c) => CONDITION_NAMES[c] ?? c),
      avoids: [...needs.sensitivities.map((x) => SENSITIVITY_NAMES[x] ?? x), ...(needs.customAvoid ?? [])],
    },
    limits: (ctx?.targets.list ?? []).map((t) => ({ nutrient: TRACKED_NAME[t.nutrient], perDay: dayAmount(t.nutrient, t.amount), personal: t.personal, basis: t.basis ?? null })),
    portion:
      fit && choice
        ? {
            amount: `${choice.phrase} (${Math.round(choice.amount * 10) / 10} ${unit})`,
            verdict: fit.verdict,
            headline: fit.headline,
            because: fit.because,
            day: fit.bars.map((b) => ({
              nutrient: TRACKED_NAME[b.nutrient],
              loggedToday: dayAmount(b.nutrient, b.eaten),
              thisPortion: dayAmount(b.nutrient, b.add),
              total: dayAmount(b.nutrient, b.total),
              limit: dayAmount(b.nutrient, b.limit),
              over: b.over,
            })),
          }
        : null,
    week: (args.week?.nutrients ?? [])
      .filter((r) => r.status === "over" || r.status === "near")
      .map((r) => ({
        nutrient: TRACKED_NAME[r.target.nutrient],
        status: r.status,
        mainSources: r.contributors.slice(0, 2).map((c) => ({ product: c.productName, amount: dayAmount(r.target.nutrient, c.amount), times: c.times })),
      })),
    product: { ...base.product, packSize: snap.product.packSize > 0 ? snap.product.packSize : null, category: snap.product.categoryName },
    rating: base.verdict,
    options: [
      ...snap.alternatives.map(option("checked")),
      ...(snap.unverifiedOptions ?? []).map(option("unchecked")),
      ...(snap.nearMatches ?? []).map(option("near_match")),
      ...(snap.swaps ?? []).map(option("swap")),
    ].slice(0, MAX_OPTIONS),
  };
}

const Schema = z.object({
  tips: z.array(z.object({ title: z.string(), text: z.string() })),
  options: z.array(z.object({ id: z.string(), text: z.string() })),
  ingredients: z.array(z.object({ name: z.string(), text: z.string() })),
  concerns: z.array(z.object({ about: z.string(), clashesWith: z.string(), text: z.string(), level: z.enum(["caution", "avoid"]) })),
});
type Raw = z.infer<typeof Schema>;

export const ADVICE_RULES = `Rules:
- NutriLens's published rules decided the rating, the daily limits, what is left of them today and every allergy check. Never change, soften or argue with any of them. You add practical advice on top, and you may add a concern they did not raise. You can never remove one.
- Use only the facts in the JSON. Never write a number that isn't in the JSON, and never work out a new one. Don't guess values that are null.
- Never call a product safe, healthy or harmless, and never say an allergy check means it is safe.
- No diagnosis and no advice about medicines, doses, symptoms or treatment. Food and shopping only.
- Never suggest a food or ingredient that is in "avoids", or that plainly clashes with a condition or diet in "conditions".
- When person.name is null, speak to the shopper as "you". When it has a name, the shopper is buying for that person: write about them by that name.
- Plain, friendly English for a shopper in Nigeria. Short sentences. Foods people there cook and buy. No headings, no markdown.`;

const PROMPT = `You are NutriLens's nutrition adviser. A shopper has scanned a packaged food or drink. You are given JSON: the person it is for, their daily limits, what the amount they are about to have does to their day, the main sources in their past week's food log, the product's label facts, NutriLens's rating with its reasons, and the better options NutriLens found.

${ADVICE_RULES}

Write:
- tips: exactly 3 things this person can do, the most useful first. Each has a title (a short instruction ending in a full stop, like "Use half the seasoning sachet.") and a text (one sentence on why it helps THIS person, tied to their limits, goal, conditions or week). Think about: how to prepare or portion this product, what to eat with it, and what to go easy on for the rest of today. If portion.verdict is "over", the first tip is about having less of it or choosing something else. Don't repeat the verdict.
- options: for each product in "options", one sentence on why it would suit this person better than the scanned product, from its reasons and their needs. Use its id. Leave an option out if you have nothing true to add.
- ingredients: up to 4 ingredients from the product's list that a shopper may not recognise (additives, E-numbers, unfamiliar names): the name as written and one sentence on what it is. Leave out everyday foods.
- concerns: your own review of the label against this person. Read product.ingredients, product.allergyAdvice and product.mayContain against person.conditions, person.avoids, their age and their goal. List only what NutriLens's reasons (rating.reasons) did NOT already raise: an ingredient that is another name for, or is made from, something in "avoids"; an ingredient that plainly clashes with one of their conditions; something unsuitable for their age. "about" is the ingredient or label words exactly as written on the label. "clashesWith" is the one entry of person.conditions or person.avoids it clashes with, copied exactly, or "age" or "goal". If you can't name one, there is no concern: an allergen on the label that this person did not list is NOT a concern for them. "text" is one sentence on why it matters for THIS person. "level" is "avoid" when you think they should not have it (an allergen source, for example) and "caution" otherwise. You can only add a concern: never say a reason of NutriLens's is wrong, and never say something is fine. Most products need none: an empty list is the usual answer. Be sure before you add one.`;

/** Every number written in `text` (E621 → 621, 0.5 g → 0.5). */
function numbersIn(text: string): string[] {
  return (text.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => String(Number(n.replace(/,(?=\d{3}\b)/g, "").replace(",", "."))));
}

/**
 * True when every number in `text` is in the data the model was given. 0 to 10 pass as ordinary
 * words ("2 or 3 times a week"). Shared with ask.ts.
 */
export function numbersGrounded(source: string, text: string): boolean {
  const allowed = new Set([...numbersIn(source), ...Array.from({ length: 11 }, (_, i) => String(i))]);
  return text.trim().length > 0 && numbersIn(text).every((n) => allowed.has(n));
}

const tidy = (t: string, max: number) => t.replace(/\s+/g, " ").trim().slice(0, max);

/** At most this many AI concerns on a result. */
const MAX_CONCERNS = 3;

/** Keeps only what the data supports; null when no tip and no concern survives. */
export function groundedAdvice(input: AdviceInput, raw: Omit<Raw, "concerns"> & { concerns?: Raw["concerns"] }, model: string): Advice | null {
  const source = JSON.stringify(input);
  const ok = (t: string) => numbersGrounded(source, t);
  // A tip that names something the person avoids is dropped, whatever else it says.
  const avoids = input.person.avoids.map((a) => a.toLowerCase()).filter((a) => a.length > 2);
  const clean = (t: string) => !avoids.some((a) => new RegExp(`\\b(add|with|try|use|eat|drink|have)\\b[^.]*\\b${a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(t));
  const tips = raw.tips
    .filter((t) => ok(t.title + " " + t.text) && clean(t.title + " " + t.text))
    .slice(0, 3)
    .map((t) => ({ title: tidy(t.title, 120), text: tidy(t.text, 320) }));
  // A concern must point at words that are on the label, and add to the rules' reasons, not repeat them.
  const label = [...input.product.ingredients, input.product.allergyAdvice, input.product.mayContain].join(" | ").toLowerCase();
  const said = input.rating.reasons.map((x) => x.text).join(" | ").toLowerCase();
  const concerns: AiConcern[] = [];
  // It must be about THIS person: one of their own needs, their age or their goal.
  const needs = new Set([...input.person.conditions, ...input.person.avoids].map((x) => x.toLowerCase()));
  if (input.person.age !== null) needs.add("age");
  if (input.person.goal !== null) needs.add("goal");
  for (const c of raw.concerns ?? []) {
    const about = c.about.replace(/\s+/g, " ").trim();
    const key = about.toLowerCase();
    if (key.length < 3 || !label.includes(key) || said.includes(key)) continue;
    if (!needs.has(c.clashesWith.trim().toLowerCase())) continue;
    if (!ok(c.text) || concerns.some((x) => x.about.toLowerCase() === key)) continue;
    concerns.push({ about: tidy(about, 80), text: tidy(c.text, 300), level: c.level === "avoid" ? "avoid" : "caution" });
    if (concerns.length === MAX_CONCERNS) break;
  }
  if (!tips.length && !concerns.length) return null;
  const ids = new Set(input.options.map((o) => o.id));
  const options: Record<string, string> = {};
  for (const o of raw.options) if (ids.has(o.id) && ok(o.text) && clean(o.text) && !options[o.id]) options[o.id] = tidy(o.text, 280);
  const listed = input.product.ingredients.join(" | ").toLowerCase();
  return {
    concerns,
    tips,
    options,
    ingredients: raw.ingredients
      .filter((i) => i.name.trim().length > 1 && listed.includes(i.name.trim().toLowerCase()) && ok(i.text))
      .slice(0, 4)
      .map((i) => ({ name: tidy(i.name, 80), text: tidy(i.text, 300) })),
    model,
  };
}

/** Fixed advice for tests (no network): built from the input, with things the checks must drop. */
function fixture(input: AdviceInput): Raw {
  return {
    tips: [
      { title: "Have a smaller amount.", text: input.portion ? `NutriLens says: ${input.portion.headline}.` : "It leaves more of your day for other meals." },
      { title: "An invented figure.", text: "This adds 987 g of salt." },
      ...(input.person.avoids[0] ? [{ title: `Add some ${input.person.avoids[0]}.`, text: "A tip that names something the person avoids." }] : []),
      { title: "Go easy on salty food later today.", text: "Other meals add to the same limits." },
    ],
    options: [...input.options.slice(0, 1).map((o) => ({ id: o.id, text: `${o.name} suits ${input.person.name ?? "you"} better.` })), { id: "not-offered", text: "A product the rules engine never offered." }],
    ingredients: input.product.ingredients.slice(0, 1).map((name) => ({ name, text: "A listed ingredient." })),
    concerns: [
      ...input.product.ingredients.slice(-1).map((about) => ({ about, clashesWith: input.person.conditions[0] ?? input.person.avoids[0] ?? "age", text: "A concern about something on the label.", level: "caution" as const })),
      { about: "unicorn dust", clashesWith: input.person.conditions[0] ?? "age", text: "A concern about something that isn't on the label.", level: "avoid" as const },
      ...input.product.ingredients.slice(0, 1).map((about) => ({ about, clashesWith: "an allergy they never listed", text: "A concern that isn't about this person.", level: "avoid" as const })),
    ],
  };
}

const g = globalThis as unknown as { __nlAdvice?: Lru<Advice> };
const cache = (g.__nlAdvice ??= new Lru<Advice>(500));

/** Tests only. */
export const clearAdviceCache = () => cache.clear();

/** The same switch as "Explain this result": RESULT_EXPLAINER. */
export function adviserOn(): boolean {
  return config.explainer !== "none";
}

/** Null when the adviser is off, or when nothing it wrote passes the checks. The caller checks consent. */
export async function adviseResult(input: AdviceInput): Promise<Advice | null> {
  if (config.explainer === "none") return null;
  const key = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const hit = cache.get(key);
  if (hit) return hit;
  let out: Advice | null = null;
  if (config.explainer === "fixture") out = groundedAdvice(input, fixture(input), "fixture");
  else {
    try {
      const answer = await askForJson({ schema: Schema, system: PROMPT, content: JSON.stringify(input), effort: "low", timeoutMs: 60_000, maxRetries: 1 });
      out = answer ? groundedAdvice(input, answer.data, answer.model) : null;
    } catch {
      out = null; // The result stands on its own; the page shows its fixed tips.
    }
  }
  if (out) cache.set(key, out);
  return out;
}
