import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { amountText, TRACKED_NAME, type IntakeReport, type Targets } from "@nutrilens/rules";
import { askForJson } from "./ai";
import { config } from "./config";
import type { Swap } from "./food-tracking";
import { Lru } from "./result-cache";

/**
 * "Review my week" on the food log (owner feedback 2026-12-05: "the AI should monitor food
 * consumption"): a short, personal write-up of the week's report, by a language model, only when
 * the person asks for it. Like "Explain this result" (explain.ts):
 * - the warnings, targets and totals come from NutriLens's rules (targets.ts) and are shown
 *   above it exactly as they are; the model only puts them in plain words;
 * - every number it writes must be in the data it was given, or the sentence is dropped (and
 *   a summary that fails means no review at all);
 * - a product it names must be one in the data.
 *
 * What is sent: the targets (whose reasons can name a health condition the person declared),
 * the week's totals and warnings, the names of the products they logged and of the suggested
 * swaps. No name, account, email or other part of their profile.
 */

export interface ReviewInput {
  days: number;
  entries: number;
  daysLogged: number;
  targets: { nutrient: string; perDay: string; personal: boolean; why: string }[];
  findings: { nutrient: string; status: string; total: string | null; atLeast: boolean; warning: string; mainSources: { product: string; amount: string; times: number }[] }[];
  patterns: string[];
  swaps: { nutrient: string; instead: string; options: string[] }[];
}

export interface Review {
  summary: string;
  tips: string[];
  model: string;
}

export function reviewInput(report: IntakeReport, targets: Targets, swaps: readonly Swap[]): ReviewInput {
  return {
    days: report.days,
    entries: report.count,
    daysLogged: report.daysLogged,
    targets: targets.list.map((t) => ({ nutrient: TRACKED_NAME[t.nutrient], perDay: amountText(t.nutrient, t.amount), personal: t.personal, why: t.why })),
    findings: report.nutrients
      .filter((r) => r.status !== "no_data")
      .map((r) => ({
        nutrient: TRACKED_NAME[r.target.nutrient],
        status: r.status,
        total: r.total === null ? null : amountText(r.target.nutrient, r.total),
        atLeast: r.lowerBound,
        warning: r.message,
        mainSources: r.contributors.slice(0, 3).map((c) => ({ product: c.productName, amount: amountText(r.target.nutrient, c.amount), times: c.times })),
      })),
    patterns: report.patterns,
    swaps: swaps.map((s) => ({ nutrient: TRACKED_NAME[s.nutrient], instead: s.from.productName, options: s.options.map((o) => o.name) })),
  };
}

const Schema = z.object({ summary: z.string(), tips: z.array(z.string()) });

const PROMPT = `You review a week of logged packaged foods for a shopper in Nigeria, in plain, friendly English.

You are given JSON: their daily targets (with why each target is set, which may mention their health profile), what NutriLens found in their food log over the period (status "over", "near" or "ok" per nutrient, with the warning NutriLens already shows them), the products that added the most, patterns, and lower options NutriLens found in the same category.

Rules:
- Use only the facts in the JSON. Never write a number that isn't in the JSON, and copy amounts exactly as written there ("11.5 g").
- Never change or soften a warning. Nothing "over" is fine.
- Connect it to the person: when a target is personal, say it is set for their health profile (for example "because your profile includes high blood pressure, your salt target is lower").
- Only name products that are in the JSON. Suggest the lower options it lists; don't invent others.
- Only packaged foods they logged are counted; don't judge their whole diet.
- No diagnosis, no medical or treatment advice, no calling any food safe or healthy.
- Speak to them as "you". Short sentences. No headings, no markdown.

Write:
- summary: 2 or 3 sentences on how their week looks against their targets, most important first.
- tips: up to 3 short, practical sentences, each tied to a finding (for example a swap). Empty if everything is within target.`;

function numbersIn(text: string): string[] {
  return (text.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => String(Number(n.replace(",", ""))));
}

/** Keeps only what the data supports (as explain.ts): numbers 0–10 pass as words; any other must be in the input. */
export function groundedReview(input: ReviewInput, raw: z.infer<typeof Schema>, model: string): Review | null {
  const allowed = new Set([...numbersIn(JSON.stringify(input)), ...Array.from({ length: 11 }, (_, i) => String(i))]);
  const ok = (t: string) => t.trim().length > 0 && numbersIn(t).every((n) => allowed.has(n));
  const tidy = (t: string, max: number) => t.replace(/\s+/g, " ").trim().slice(0, max);
  if (!ok(raw.summary)) return null;
  return { summary: tidy(raw.summary, 700), tips: raw.tips.filter(ok).slice(0, 3).map((t) => tidy(t, 300)), model };
}

function fixture(input: ReviewInput): z.infer<typeof Schema> {
  const top = input.findings[0];
  return {
    summary: top ? `This week your ${top.nutrient} was ${top.status} your target.` : "Nothing to review yet.",
    tips: ["An invented figure of 999 g is dropped.", ...(input.swaps[0] ? [`Try ${input.swaps[0].options[0] ?? "a lower option"} instead of ${input.swaps[0].instead}.`] : [])],
  };
}

const g = globalThis as unknown as { __nlReview?: Lru<Review> };
const cache = (g.__nlReview ??= new Lru<Review>(500));

export function reviewOn(): boolean {
  return config.explainer !== "none";
}

/** Null when reviews are off, or when none passes the checks. */
export async function reviewWeek(input: ReviewInput): Promise<Review | null> {
  if (config.explainer === "none" || input.entries === 0) return null;
  const key = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const hit = cache.get(key);
  if (hit) return hit;
  let out: Review | null = null;
  if (config.explainer === "fixture") out = groundedReview(input, fixture(input), "fixture");
  else {
    try {
      const answer = await askForJson({ schema: Schema, system: PROMPT, content: JSON.stringify(input), effort: "low", timeoutMs: 60_000, maxRetries: 1 });
      out = answer ? groundedReview(input, answer.data, answer.model) : null;
    } catch {
      out = null; // The report above stands on its own.
    }
  }
  if (out) cache.set(key, out);
  return out;
}
