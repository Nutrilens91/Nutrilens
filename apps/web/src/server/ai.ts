import type { z } from "zod";

/**
 * One place for every call NutriLens makes to a language model (label photos, label translation,
 * avoid words, result explanations). Each feature has its own on/off switch in config; this file
 * only says which model answers and how a structured answer comes back.
 *
 * The model: AI_MODEL, default Claude Haiku 5.5 ($0.10 / $0.50 per million tokens in / out; a
 * label photo read costs about a tenth of a US cent). Set AI_MODEL=claude-sonnet-5-5 or
 * claude-opus-5-5 for more careful reading at a higher price. Same ANTHROPIC_API_KEY either way.
 *
 * No "server-only" import: scripts/ops/read-labels.ts uses it through label-reader.ts.
 *
 * What a model says is never a fact on its own: every caller checks the answer against a
 * schema, and the rules engine, not the model, decides every verdict.
 */

export const DEFAULT_AI_MODEL = "claude-haiku-5-5";

const MODEL_NAME = /^claude-[a-z0-9-]{3,60}$/;

export function aiModel(): string {
  const m = (process.env.AI_MODEL ?? "").trim();
  return MODEL_NAME.test(m) ? m : DEFAULT_AI_MODEL;
}

/**
 * The model that reviews advice before it is shown (ai-advice.ts: reviewAdvice): AI_REVIEW_MODEL,
 * or the same model as everything else. A stronger model here catches more, at its price.
 */
export function aiReviewModel(): string {
  const m = (process.env.AI_REVIEW_MODEL ?? "").trim();
  return MODEL_NAME.test(m) ? m : aiModel();
}

/**
 * Anthropic's server-side fallback (a declined request re-run on another model) exists for the
 * Opus, Sonnet 5.5 and Fable models. Haiku has none: a declined request stays declined.
 */
function serverFallback(model: string): boolean {
  return !model.startsWith("claude-haiku");
}

export interface WebPage {
  url: string;
  title: string;
}

/** A search turn the API paused is resumed at most this many times. */
const MAX_RESUMES = 2;

/**
 * As askForJson, with web search: the model looks things up first. `pages` are the results the
 * search returned, so a caller can check that a link in the answer is a real one. Searches cost
 * $10 per 1,000 on top of the tokens. Null when there is no usable answer; API errors throw.
 */
export async function askWithWebSearch<S extends z.ZodType>(req: {
  schema: S;
  system: string;
  content: string;
  effort: Effort;
  maxSearches: number;
  timeoutMs: number;
}): Promise<{ data: z.infer<S>; model: string; pages: WebPage[] } | null> {
  const Anthropic = (await import("@anthropic-ai/sdk")).default;
  const { zodOutputFormat } = await import("@anthropic-ai/sdk/helpers/zod");
  const client = new Anthropic({ timeout: req.timeoutMs, maxRetries: 1 });
  const model = aiModel();
  const messages: import("@anthropic-ai/sdk").Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: req.content }];
  const pages: WebPage[] = [];
  for (let turn = 0; turn <= MAX_RESUMES; turn++) {
    const response = await client.beta.messages.create({
      model,
      max_tokens: 8000,
      ...(serverFallback(model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      output_config: { effort: req.effort, format: zodOutputFormat(req.schema) },
      system: req.system,
      // "direct": plain search, without running code to filter the results.
      tools: [{ type: "web_search_20260318", name: "web_search", max_uses: req.maxSearches, allowed_callers: ["direct"], user_location: { type: "approximate", country: "NG" } }],
      messages,
    });
    // A failed search is an object with an error code, not a list.
    for (const b of response.content) if (b.type === "web_search_tool_result" && Array.isArray(b.content)) for (const x of b.content) pages.push({ url: x.url, title: x.title });
    if (response.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: response.content });
      continue;
    }
    if (response.stop_reason !== "end_turn") return null;
    // With a server tool the answer is the LAST text block; earlier ones are remarks between searches.
    const last = response.content.filter((b) => b.type === "text").at(-1);
    let json: unknown;
    try {
      json = JSON.parse(last?.text ?? "");
    } catch {
      return null;
    }
    const parsed = req.schema.safeParse(json);
    return parsed.success ? { data: parsed.data, model: response.model, pages } : null;
  }
  return null;
}

export type Effort = "low" | "medium" | "high";

export interface JsonRequest<S extends z.ZodType> {
  schema: S;
  system?: string;
  content: string | import("@anthropic-ai/sdk").Anthropic.Beta.BetaContentBlockParam[];
  effort: Effort;
  timeoutMs?: number;
  maxRetries?: number;
  /** Another model than AI_MODEL for this one request (a Claude model name). */
  model?: string;
}

/**
 * Asks the model for an answer in `schema`'s shape. Null when there is no usable answer: a
 * refusal, a cut-off reply, or JSON that doesn't fit the schema. Network and API errors throw;
 * each caller decides what a failure means for its feature.
 */
export async function askForJson<S extends z.ZodType>(req: JsonRequest<S>): Promise<{ data: z.infer<S>; model: string } | null> {
  const Anthropic = (await import("@anthropic-ai/sdk")).default;
  const { zodOutputFormat } = await import("@anthropic-ai/sdk/helpers/zod");
  const client = new Anthropic({ timeout: req.timeoutMs ?? 120_000, maxRetries: req.maxRetries ?? 2 });
  const model = req.model && MODEL_NAME.test(req.model) ? req.model : aiModel();
  const response = await client.beta.messages.create({
    model,
    max_tokens: 16000,
    ...(serverFallback(model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
    output_config: { effort: req.effort, format: zodOutputFormat(req.schema) },
    ...(req.system ? { system: req.system } : {}),
    messages: [{ role: "user", content: req.content }],
  });
  if (response.stop_reason === "refusal" || response.stop_reason === "max_tokens") return null;
  const text = response.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = req.schema.safeParse(json);
  // The model that answered: a fallback model may have.
  return parsed.success ? { data: parsed.data, model: response.model } : null;
}
