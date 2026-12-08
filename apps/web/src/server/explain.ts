import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { matchLabel, type Assessment } from "@nutrilens/rules";
import type { CatalogueProduct } from "@/lib/catalogue-types";
import { askForJson } from "./ai";
import { config } from "./config";
import { Lru } from "./result-cache";

/**
 * A plain-language explanation of a result (blueprint §8: "explain ingredients … and produce
 * readable summaries grounded in supplied data"; §8.1 step 8: "generate explanations from the
 * structured results"). Written by a language model only when the person asks for it.
 *
 * The model explains; it never decides. The verdict, score and reasons come from the rules
 * engine and are shown above the explanation exactly as before. What the model may write is
 * checked here before anyone sees it:
 * - every number it writes must be one that is in the data it was given (no invented values);
 * - an ingredient it explains must be on the product's ingredient list;
 * - a summary that fails either check means no explanation at all.
 *
 * What is sent: the product's label facts and the result's verdict and reasons. The reasons can
 * name a health need the person declared ("You declared a peanut allergy"); nothing else about
 * them is sent: no name, account, email or other part of their profile.
 */

export interface ExplainInput {
  product: {
    name: string;
    brand: string;
    kind: "food" | "drink";
    per: "100 g" | "100 ml";
    servingSize: number | null;
    nutrition: Record<string, number | null>;
    ingredients: readonly string[];
    allergyAdvice: string;
    mayContain: string;
    readFromPhoto: boolean;
  };
  verdict: {
    label: string;
    personal: boolean;
    score: number | null;
    reasons: { kind: string; text: string }[];
  };
  generalScore: number | null;
}

export interface Explanation {
  summary: string;
  points: string[];
  ingredients: { name: string; text: string }[];
  model: string;
}

export function explainInput(product: CatalogueProduct, assessment: Assessment, generalScore: number | null): ExplainInput {
  return {
    product: {
      name: product.name,
      brand: product.brand,
      kind: product.kind,
      per: product.kind === "drink" ? "100 ml" : "100 g",
      servingSize: product.servingSize ?? null,
      nutrition: {
        energy_kcal: product.nutr.energy_kcal,
        fat_g: product.nutr.fat_g,
        saturated_fat_g: product.nutr.saturates_g,
        sugars_g: product.nutr.sugars_g,
        salt_g: product.nutr.salt_g,
        carbohydrate_g: product.carbs_g ?? null,
        protein_g: product.protein_g ?? null,
        fibre_g: product.fibre_g ?? null,
      },
      ingredients: product.ingredients.slice(0, 80),
      allergyAdvice: product.allergyAdvice ?? "",
      mayContain: product.mayContain,
      readFromPhoto: product.id === "label-check",
    },
    verdict: {
      label: matchLabel(assessment),
      personal: assessment.personal,
      score: assessment.score,
      reasons: assessment.evidence.map((e) => ({ kind: e.code, text: e.text })),
    },
    generalScore,
  };
}

const Schema = z.object({
  summary: z.string(),
  points: z.array(z.string()),
  ingredients: z.array(z.object({ name: z.string(), text: z.string() })),
});

const PROMPT = `You explain a packaged-food check to a shopper in Nigeria, in plain, friendly English.

You are given JSON: the product's label facts (nutrition per 100 g or 100 ml) and NutriLens's verdict with its reasons. The verdict was decided by NutriLens's published rules. Your job is only to explain it.

Rules:
- Never change, soften or argue with the verdict. If it is "Not suitable", say plainly not to eat or drink it, and why.
- Use only the facts in the JSON. Never write a number that isn't in the JSON. Don't guess values that are null; say they aren't on record.
- "No conflicts" or a good score is not a promise that the product is safe. Never call a product safe, healthy or harmless.
- No diagnosis, no medical or treatment advice. Don't mention doctors unless a reason does.
- When readFromPhoto is true, the facts were read from the person's photo and nobody has checked them: remind them to compare with the pack.
- Speak to the shopper as "you". Short sentences. No headings, no markdown.
- Connect the result to the person. When personal is true and a reason comes from their health profile (an allergy, intolerance, condition or something they avoid), start from their profile, then the product, then what it means for them. For example: "Based on your health profile, you have a peanut allergy. This product contains peanuts, so it is not suitable for you." Name only needs that a reason names; never guess others.
- When personal is false, say this is a general rating, and that adding health needs to their profile would check it against their allergies and conditions.

Write:
- summary: 2 or 3 sentences: what the verdict means for this person and the main reason, tied to their health profile as above.
- points: up to 4 short sentences on what matters most in the reasons and the nutrition (for example salt or sugar against the reasons given). Empty if there is nothing to add.
- ingredients: up to 5 ingredients from the list that a shopper may not recognise (additives, E-numbers, unfamiliar names). For each, name as written on the list and one sentence on what it is and why it is used. Leave out everyday foods (sugar, salt, wheat flour, water).`;

/** Every number written in `text` (E621 → 621, 0.5 g → 0.5). */
function numbersIn(text: string): string[] {
  return (text.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => String(Number(n.replace(",", "."))));
}

/**
 * Keeps only what the data supports. Numbers 0 to 10 pass as ordinary words ("2 reasons");
 * any other number must appear in the data the model was given. A point or ingredient note
 * that fails is dropped; a summary that fails means no explanation (null).
 */
export function grounded(input: ExplainInput, raw: z.infer<typeof Schema>, model: string): Explanation | null {
  const source = JSON.stringify(input);
  const allowed = new Set([...numbersIn(source), ...Array.from({ length: 11 }, (_, i) => String(i))]);
  const ok = (t: string) => t.trim().length > 0 && numbersIn(t).every((n) => allowed.has(n));
  const tidy = (t: string, max: number) => t.replace(/\s+/g, " ").trim().slice(0, max);
  if (!ok(raw.summary)) return null;
  const listed = input.product.ingredients.join(" | ").toLowerCase();
  return {
    summary: tidy(raw.summary, 700),
    points: raw.points.filter(ok).slice(0, 4).map((p) => tidy(p, 400)),
    ingredients: raw.ingredients
      .filter((i) => i.name.trim().length > 1 && listed.includes(i.name.trim().toLowerCase()) && ok(i.text))
      .slice(0, 5)
      .map((i) => ({ name: tidy(i.name, 80), text: tidy(i.text, 300) })),
    model,
  };
}

/** Fixed explanation for tests (no network): built from the input, like the model's. */
function fixture(input: ExplainInput): z.infer<typeof Schema> {
  return {
    summary: `NutriLens rated this "${input.verdict.label}".${input.verdict.reasons[0] ? ` ${input.verdict.reasons[0].text}` : ""}`,
    points: [`The values shown are per ${input.product.per}.`, "An invented figure of 999 g is dropped."],
    ingredients: input.product.ingredients.slice(0, 1).map((name) => ({ name, text: "A listed ingredient." })),
  };
}

const g = globalThis as unknown as { __nlExplain?: Lru<Explanation> };
const cache = (g.__nlExplain ??= new Lru<Explanation>(500));

export function explainerOn(): boolean {
  return config.explainer !== "none";
}

/** Null when explanations are off, or when no explanation passes the checks. */
export async function explainResult(input: ExplainInput): Promise<Explanation | null> {
  if (config.explainer === "none") return null;
  const key = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const hit = cache.get(key);
  if (hit) return hit;
  let out: Explanation | null = null;
  if (config.explainer === "fixture") out = grounded(input, fixture(input), "fixture");
  else {
    try {
      const answer = await askForJson({ schema: Schema, system: PROMPT, content: JSON.stringify(input), effort: "low", timeoutMs: 60_000, maxRetries: 1 });
      out = answer ? grounded(input, answer.data, answer.model) : null;
    } catch {
      out = null; // The result above stands on its own.
    }
  }
  if (out) cache.set(key, out);
  return out;
}
