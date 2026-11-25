import "server-only";
import { z } from "zod";
import {
  CONDITIONS,
  conditionLabel,
  DEFAULT_RULES,
  interpretAvoidWord,
  interpretAvoidWords,
  SIGNAL_LEXICONS,
  VOCABULARY,
  type AvoidWordReading,
  type ConditionId,
  type RulesConfig,
  type WordLists,
} from "@nutrilens/rules";
import { and, eq, inArray, schema, sql } from "@nutrilens/db";
import { getDb } from "./db";
import { rateLimit } from "./ops";
import { getActiveRules } from "./rules-store";

/**
 * What a person's own avoid words mean (the profile side of the shared vocabulary).
 *
 * Most of it needs no model (rules: interpret.ts): names of concepts, near-miss spellings, items
 * of a ticked-box list, and conditions typed as words. Only a word none of that understands
 * ("cacahuete", "ajinomoto", "chicharrón") is put to the word interpreter, a model that maps it
 * onto the vocabulary. Providers (WORD_INTERPRETER): "anthropic" (Claude), "fixture" (tests),
 * "none" (default: such words are simply matched as written).
 *
 * Privacy: an avoid word can reveal an allergy, so it is health data. What leaves the server is
 * the bare word, in a batch with nothing else: no user id, no session, no other part of the
 * profile, not even the person's other (understood) words. The answer is kept by word only
 * (avoid_word_meanings), so the same word is never sent twice and nobody can be linked to it.
 *
 * Whatever comes back is a *suggestion* shown in the profile form. Nothing is changed until the
 * person chooses it, and the rules engine never calls a model.
 */

export type WordInterpreterProvider = "anthropic" | "fixture" | "none";

export function wordInterpreterProvider(): WordInterpreterProvider {
  const v = process.env.WORD_INTERPRETER;
  return v === "anthropic" || v === "fixture" ? v : "none";
}

export const WORD_INTERPRETER_MODEL = "claude-opus-5-5";

/** What the interpreter says about one word, as stored. */
export type WordMeaning =
  | { kind: "concept"; conceptId: string; relation: "same" | "kind_of" }
  | { kind: "condition"; condition: ConditionId }
  | { kind: "food"; english: string | null }
  | { kind: "unclear" };

const Schema = z.object({
  words: z.array(
    z.object({
      word: z.string(),
      kind: z.enum(["concept", "condition", "food", "unclear"]),
      conceptId: z.string().nullable(),
      relation: z.enum(["same", "kind_of"]).nullable(),
      condition: z.string().nullable(),
      english: z.string().nullable(),
    }),
  ),
});

const fold = (w: string) =>
  w
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const WORD_OK = /^[\p{L}\p{M}][\p{L}\p{M}\s'-]{1,39}$/u;

function prompt(): string {
  const concepts = VOCABULARY.map((c) => `- ${c.id}: ${c.label}${c.parent ? ` (a kind of ${c.parent})` : ""}. Typed as: ${c.names.join(", ")}`).join("\n");
  const conditions = CONDITIONS.map((c) => `- ${c}: ${conditionLabel(c)}`).join("\n");
  return `NutriLens checks packaged food sold in Nigeria against each person's allergies and the things they avoid. People can type their own words for things to avoid. You will get a few of those words that NutriLens didn't recognise, one per line, with no other context. For each, say what it means so NutriLens can suggest a word it does understand. The person sees your answer as a suggestion and decides; a wrong suggestion about an allergen could mislead them, so say "unclear" rather than guess.

The words can be in English, Nigerian Pidgin, Yoruba, Hausa, Igbo, French or another language, can be brand names, and can be misspelt.

NutriLens understands these concepts (id: meaning):
${concepts}

And these health conditions (id: meaning):
${conditions}

For each word, return:
- word: the word exactly as given.
- kind:
  - "concept" when the word means one of the concepts above. Give its id in conceptId, and relation "same" when the word is another name for exactly that concept ("cacahuete" is peanut, "ajinomoto" is MSG), or "kind_of" when it is one item within it ("chicharrón" is a kind of pork, "feta" is a kind of milk product). Choose the most specific concept that fits.
  - "condition" when the word is one of the health conditions above, not something to look for on a label. Give its id in condition.
  - "food" when it is a food, ingredient or additive that none of the concepts cover ("onion", "oignon", "okra"). If the word isn't the everyday English name printed on food labels, give that name in english ("oignon" is "onion", "ila" is "okra"); otherwise leave english null.
  - "unclear" when it isn't a food or ingredient that a label could show ("junk", "healthy", a person's name), or you aren't sure what it means.
- Leave conceptId, relation, condition and english null when they don't apply.`;
}

async function askClaude(words: readonly string[]): Promise<Map<string, { meaning: WordMeaning; model: string }>> {
  const out = new Map<string, { meaning: WordMeaning; model: string }>();
  const Anthropic = (await import("@anthropic-ai/sdk")).default;
  const { zodOutputFormat } = await import("@anthropic-ai/sdk/helpers/zod");
  const client = new Anthropic({ timeout: 60_000, maxRetries: 1 });
  const response = await client.beta.messages.create({
    model: WORD_INTERPRETER_MODEL,
    max_tokens: 16000,
    // If the safety classifier declines, retry on Anthropic's recommended fallback model.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium", format: zodOutputFormat(Schema) },
    system: prompt(),
    // The words and nothing else: no user, no profile.
    messages: [{ role: "user", content: words.join("\n") }],
  });
  if (response.stop_reason === "refusal" || response.stop_reason === "max_tokens") return out;
  let json: unknown;
  try {
    json = JSON.parse(response.content.map((b) => (b.type === "text" ? b.text : "")).join(""));
  } catch {
    return out;
  }
  const parsed = Schema.safeParse(json);
  if (!parsed.success) return out;
  const asked = new Set(words.map(fold));
  for (const w of parsed.data.words) {
    const key = fold(w.word);
    if (!asked.has(key) || out.has(key)) continue;
    const meaning = checked(w);
    if (meaning) out.set(key, { meaning, model: response.model });
  }
  return out;
}

/** Only answers that point at something real are kept: a concept or condition that exists, a usable word. */
function checked(w: z.infer<typeof Schema>["words"][number]): WordMeaning | null {
  if (w.kind === "concept") {
    if (!w.conceptId || !VOCABULARY.some((c) => c.id === w.conceptId)) return null;
    return { kind: "concept", conceptId: w.conceptId, relation: w.relation === "same" ? "same" : "kind_of" };
  }
  if (w.kind === "condition") return (CONDITIONS as readonly string[]).includes(w.condition ?? "") ? { kind: "condition", condition: w.condition as ConditionId } : null;
  if (w.kind === "food") {
    const english = (w.english ?? "").trim().replace(/\s+/g, " ");
    return { kind: "food", english: english && WORD_OK.test(english) && fold(english) !== fold(w.word) ? english : null };
  }
  return { kind: "unclear" };
}

/** Fixed answers for tests, by folded word. */
export const FIXTURE_MEANINGS: Readonly<Record<string, WordMeaning>> = {
  cacahuete: { kind: "concept", conceptId: "peanut", relation: "same" },
  ajinomoto: { kind: "concept", conceptId: "msg", relation: "same" },
  chicharron: { kind: "concept", conceptId: "pork", relation: "kind_of" },
  feta: { kind: "concept", conceptId: "milk", relation: "kind_of" },
  oignon: { kind: "food", english: "onion" },
  okra: { kind: "food", english: null },
  "sugar sickness": { kind: "condition", condition: "diabetes" },
  "junk food": { kind: "unclear" },
};

async function ask(words: readonly string[], provider: WordInterpreterProvider): Promise<Map<string, { meaning: WordMeaning; model: string }>> {
  if (provider === "anthropic") return askClaude(words);
  const out = new Map<string, { meaning: WordMeaning; model: string }>();
  if (provider === "fixture") for (const w of words) if (FIXTURE_MEANINGS[fold(w)]) out.set(fold(w), { meaning: FIXTURE_MEANINGS[fold(w)]!, model: "fixture" });
  return out;
}

function wordLists(rules: RulesConfig): WordLists {
  return (l) => (l.kind === "sensitivity" ? (rules.lexicons[l.id] ?? DEFAULT_RULES.lexicons[l.id]) : (rules.signals?.[l.id] ?? SIGNAL_LEXICONS[l.id]));
}

/** The interpreter's answer as something the profile form can offer. */
export function toReading(word: string, m: WordMeaning, lists: WordLists): AvoidWordReading {
  if (m.kind === "unclear") return { word, kind: "unclear" };
  if (m.kind === "condition") return { word, kind: "condition", condition: m.condition, label: conditionLabel(m.condition) };
  if (m.kind === "food") {
    if (!m.english) return { word, kind: "unknown" };
    // The English name may itself be something NutriLens understands ("cacahuète" → "peanut").
    const english = interpretAvoidWord(m.english, lists);
    if (english.kind === "member" || english.kind === "condition") return { ...english, word };
    return { word, kind: "replace", suggest: m.english, checkedAs: english.kind === "understood" ? english.checkedAs : [], why: "meaning" };
  }
  const c = VOCABULARY.find((x) => x.id === m.conceptId);
  if (!c) return { word, kind: "unknown" };
  // One item of a ticked-box list: offer the tick box, as for "prawn".
  if (m.relation === "kind_of" && c.list?.kind === "sensitivity") return { word, kind: "member", sensitivity: c.list.id, label: c.label };
  return { word, kind: "replace", suggest: c.names[0] ?? c.label, checkedAs: [c.label], why: m.relation === "same" ? "meaning" : "kind" };
}

/** At most this many interpreter calls an hour for one account (each call carries up to 20 words). */
const CALLS_PER_HOUR = 20;

/**
 * Reads a person's avoid words for the profile form. `userId` is used for the rate limit only;
 * it is never sent to the provider or stored with a word.
 */
export async function readAvoidWords(userId: string, words: readonly string[]): Promise<AvoidWordReading[]> {
  const rules = await getActiveRules();
  const lists = wordLists(rules);
  const local = interpretAvoidWords(words, lists);
  const unknown = [...new Set(local.filter((r) => r.kind === "unknown").map((r) => fold(r.word)))].filter(Boolean);
  const provider = wordInterpreterProvider();
  if (!unknown.length || provider === "none") return local;

  const db = await getDb();
  // Answers depend on the vocabulary, so one from an older rules version is asked again.
  const version = DEFAULT_RULES.version;
  const known = new Map<string, WordMeaning>();
  for (const row of await db
    .select()
    .from(schema.avoidWordMeanings)
    .where(and(inArray(schema.avoidWordMeanings.word, unknown), eq(schema.avoidWordMeanings.rulesVersion, version))))
    known.set(row.word, row.meaning as WordMeaning);
  if (known.size)
    await db
      .update(schema.avoidWordMeanings)
      .set({ asked: sql`${schema.avoidWordMeanings.asked} + 1`, lastAskedAt: new Date() })
      .where(inArray(schema.avoidWordMeanings.word, [...known.keys()]));

  const missing = unknown.filter((w) => !known.has(w));
  if (missing.length && (await rateLimit(`interpret:${userId}`, CALLS_PER_HOUR, 3600))) {
    try {
      for (const [word, { meaning, model }] of await ask(missing, provider)) {
        known.set(word, meaning);
        await db
          .insert(schema.avoidWordMeanings)
          .values({ word, meaning, model, rulesVersion: version })
          .onConflictDoUpdate({ target: schema.avoidWordMeanings.word, set: { meaning, model, rulesVersion: version, lastAskedAt: new Date() } });
      }
    } catch {
      // The provider is down or refused: the words stay matched as written.
    }
  }
  return local.map((r) => {
    const m = r.kind === "unknown" ? known.get(fold(r.word)) : undefined;
    return m ? toReading(r.word, m, lists) : r;
  });
}
