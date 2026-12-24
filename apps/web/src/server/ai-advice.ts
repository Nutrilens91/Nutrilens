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
 * The model advises; it never decides. The limits, what is left of them today, the verdict, the
 * allergy checks and which products may be offered all come from the rules engine and are on the
 * page with or without this. What the model writes is checked before anyone sees it:
 * - every number must be one that is in the data it was given (no invented or re-worked values);
 * - an option it writes about must be one the rules engine offered, by id;
 * - an ingredient it explains must be on the product's ingredient list;
 * - no tip that passes means no advice at all, and the page shows its fixed tips instead.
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

export interface Advice {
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
});

export const ADVICE_RULES = `Rules:
- NutriLens's published rules decided the rating, the daily limits, what is left of them today and every allergy check. Never change, soften or argue with any of them. You add practical advice on top.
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
- ingredients: up to 4 ingredients from the product's list that a shopper may not recognise (additives, E-numbers, unfamiliar names): the name as written and one sentence on what it is. Leave out everyday foods.`;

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

/** Keeps only what the data supports; null when no tip survives. */
export function groundedAdvice(input: AdviceInput, raw: z.infer<typeof Schema>, model: string): Advice | null {
  const source = JSON.stringify(input);
  const ok = (t: string) => numbersGrounded(source, t);
  // A tip that names something the person avoids is dropped, whatever else it says.
  const avoids = input.person.avoids.map((a) => a.toLowerCase()).filter((a) => a.length > 2);
  const clean = (t: string) => !avoids.some((a) => new RegExp(`\\b(add|with|try|use|eat|drink|have)\\b[^.]*\\b${a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(t));
  const tips = raw.tips
    .filter((t) => ok(t.title + " " + t.text) && clean(t.title + " " + t.text))
    .slice(0, 3)
    .map((t) => ({ title: tidy(t.title, 120), text: tidy(t.text, 320) }));
  if (!tips.length) return null;
  const ids = new Set(input.options.map((o) => o.id));
  const options: Record<string, string> = {};
  for (const o of raw.options) if (ids.has(o.id) && ok(o.text) && clean(o.text) && !options[o.id]) options[o.id] = tidy(o.text, 280);
  const listed = input.product.ingredients.join(" | ").toLowerCase();
  return {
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
function fixture(input: AdviceInput): z.infer<typeof Schema> {
  return {
    tips: [
      { title: "Have a smaller amount.", text: input.portion ? `NutriLens says: ${input.portion.headline}.` : "It leaves more of your day for other meals." },
      { title: "An invented figure.", text: "This adds 987 g of salt." },
      ...(input.person.avoids[0] ? [{ title: `Add some ${input.person.avoids[0]}.`, text: "A tip that names something the person avoids." }] : []),
      { title: "Go easy on salty food later today.", text: "Other meals add to the same limits." },
    ],
    options: [...input.options.slice(0, 1).map((o) => ({ id: o.id, text: `${o.name} suits ${input.person.name ?? "you"} better.` })), { id: "not-offered", text: "A product the rules engine never offered." }],
    ingredients: input.product.ingredients.slice(0, 1).map((name) => ({ name, text: "A listed ingredient." })),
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
