/**
 * Reads label text NutriLens can't read itself: an ingredient list in another language, or one
 * that is garbled (no commas, a nutrition table pasted in). It returns the same list in English,
 * in ordinary label format, so the rules engine can check it like any other list.
 *
 * Providers (LABEL_READER):
 * - "anthropic": Claude (claude-opus-5-5) with structured JSON output.
 * - "fixture": fixed readings for tests (no network).
 * - "none" (default): nothing is read.
 *
 * Whatever the provider says is a *suggestion*. It is stored as a machine reading
 * (label-readings.ts): what it finds counts against a person's allergies straight away, but a
 * product isn't "checked" or offered as an option until staff confirm the reading against the
 * pack. Only label text and the product's name are sent to a provider; never health data.
 *
 * No "server-only" import: scripts/ops/read-labels.ts uses it too.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { foreignIngredientLanguage, parseIngredients } from "@nutrilens/rules";

export interface LabelText {
  /** The product's name, for context only ("Leche condensada"). */
  name: string;
  ingredientsText: string;
  mayContain: string;
}

export interface LabelReadingResult {
  /** The language of the original list, in English ("Spanish"). "English" when it already was. */
  language: string;
  /** False when the text isn't a food ingredient list at all (a nutrition table, a recipe, a soap). */
  isIngredientList: boolean;
  /** The list in English, in label format, with any "Allergy advice: …" line at the end. */
  ingredientsEn: string;
  /** The "may contain" / traces statement in English; empty when there is none. */
  mayContainEn: string;
  /** 0 to 1: how sure the reader is that this is exactly what the label says. */
  confidence: number;
  /** Anything a reviewer should look at (a word left untranslated, a cut-off list). */
  notes: string;
  model: string;
}

export const LABEL_READER_MODEL = "claude-opus-5-5";

/**
 * Identifies the text a reading belongs to. A reading is kept by this hash, not by product
 * version: versions are immutable, the same text on another version or product has the same
 * reading, and changed text has none. Postgres computes the same value (catalogue.ts).
 */
export function labelTextHash(ingredientsText: string, mayContain: string): string {
  return createHash("sha256").update(`${ingredientsText}\n--may-contain--\n${mayContain}`, "utf8").digest("hex");
}

/** True when the rules engine can't read this list itself, so a reading would help. */
export function needsReading(ingredientsText: string): boolean {
  if (!ingredientsText.trim()) return false;
  return foreignIngredientLanguage(parseIngredients(ingredientsText).items.map((i) => i.text)) !== null;
}

const Schema = z.object({
  language: z.string(),
  isIngredientList: z.boolean(),
  ingredientsEn: z.string(),
  allergyAdviceEn: z.string().nullable(),
  mayContainEn: z.string().nullable(),
  confidence: z.number(),
  notes: z.string().nullable(),
});

const PROMPT = `You are reading the ingredient text of a packaged food sold in Nigeria, as it was typed in or copied from the pack. NutriLens checks this text against people's allergies and the foods they avoid, using English word lists. Many products are imported, so the text is often in Spanish, French, Arabic or another language, or is messy: no commas, several languages one after another, a nutrition table pasted in. Your job is to give the same list in clear English so those checks can run. A person with a milk or peanut allergy relies on the result, so an ingredient that is left out or mistranslated is the worst error you can make. A reviewer will compare your reading with the pack before it is fully trusted.

Return:
- language: the main language of the ingredient text, as an English name ("Spanish", "French", "English"). If it is already English, say "English".
- isIngredientList: false if the text is not a food ingredient list at all (only a nutrition table, a recipe, marketing text, or a non-food product such as soap). Then leave ingredientsEn empty and say why in notes.
- ingredientsEn: the full ingredient list in English, in the format of an English food label: ingredients separated by commas, in the original order, with sub-ingredients kept in brackets after their parent, and percentages and E-numbers kept as printed.
- allergyAdviceEn: the label's own "contains" allergen statement in English ("Contains milk, soy"), or null if there is none.
- mayContainEn: the "may contain" or traces statement in English ("May contain traces of nuts"), or null. This is a warning, not an ingredient, so keep it out of ingredientsEn.
- confidence: 0 to 1, how sure you are that ingredientsEn says exactly what the original says.
- notes: anything the reviewer should look at, or null.

How to translate:
- Be faithful. Do not add, drop, merge or infer ingredients, and do not correct the recipe. If the original names an ingredient vaguely ("aceite vegetal"), keep it vague ("vegetable oil").
- Use the ordinary English food-label name for each ingredient, the word a shopper would see on a pack ("leche en polvo" is "milk powder", "cacahuetes" is "peanuts", "farine de blé" is "wheat flour", "lecitina de soja" is "soy lecithin"). The allergen checks match these everyday names.
- When the same list is printed in several languages, give it once.
- When the text has no commas, separate the ingredients where the boundaries are clear. If a boundary is unclear, keep the words together and say so in notes.
- Leave out anything that isn't part of the ingredient list: nutrition values, storage or cooking instructions, addresses, slogans.
- If you cannot translate a word with confidence, keep it as written inside the list, mention it in notes, and lower the confidence. Never guess at a word that could be an allergen.
- If the text is cut off or clearly incomplete, translate what is there, say so in notes, and use a confidence below 0.6.`;

async function readWithClaude(label: LabelText): Promise<LabelReadingResult | null> {
  const Anthropic = (await import("@anthropic-ai/sdk")).default;
  const { zodOutputFormat } = await import("@anthropic-ai/sdk/helpers/zod");
  const client = new Anthropic({ timeout: 120_000, maxRetries: 2 });
  const response = await client.beta.messages.create({
    model: LABEL_READER_MODEL,
    max_tokens: 16000,
    // If the safety classifier declines (very unlikely for food labels), retry on Anthropic's
    // recommended fallback model instead of leaving the label unread.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    // Translation accuracy matters (allergens), so think carefully.
    output_config: { effort: "high", format: zodOutputFormat(Schema) },
    system: PROMPT,
    messages: [
      {
        role: "user",
        content: `Product name: ${label.name || "(not known)"}\n\nIngredient text:\n${label.ingredientsText}\n\n"May contain" text recorded separately:\n${label.mayContain || "(none)"}`,
      },
    ],
  });
  if (response.stop_reason === "refusal" || response.stop_reason === "max_tokens") return null;
  const text = response.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = Schema.safeParse(json);
  if (!parsed.success) return null;
  const r = parsed.data;
  const advice = (r.allergyAdviceEn ?? "").trim().replace(/^allergy advice\s*:\s*/i, "");
  const list = r.ingredientsEn.trim().replace(/[.\s]+$/u, "");
  return {
    language: r.language.trim().slice(0, 60) || "another language",
    isIngredientList: r.isIngredientList && list.length > 0,
    ingredientsEn: (r.isIngredientList && list ? `${list}${advice ? `. Allergy advice: ${advice}` : ""}` : "").slice(0, 6000),
    mayContainEn: (r.mayContainEn ?? "").trim().slice(0, 600),
    confidence: Math.max(0, Math.min(1, r.confidence)),
    notes: (r.notes ?? "").trim().slice(0, 1000),
    // The fallback model may have answered: record the one that did.
    model: response.model,
  };
}

/** Fixed readings for tests, by the original text. */
export const FIXTURE_READINGS: Readonly<Record<string, Omit<LabelReadingResult, "model">>> = {
  "Harina de trigo, azúcar, aceite vegetal (girasol), leche en polvo, cacahuetes, sal": {
    language: "Spanish",
    isIngredientList: true,
    ingredientsEn: "Wheat flour, sugar, vegetable oil (sunflower), milk powder, peanuts, salt",
    mayContainEn: "",
    confidence: 0.96,
    notes: "",
  },
  "Farine de riz, sucre, huile de tournesol, sel": {
    language: "French",
    isIngredientList: true,
    ingredientsEn: "Rice flour, sugar, sunflower oil, salt",
    mayContainEn: "May contain traces of nuts",
    confidence: 0.95,
    notes: "",
  },
};

/**
 * A reading the engine can't use is no reading: the English must be readable by the same
 * detector that found the original unreadable, and never empty for something called a list.
 */
function usable(r: LabelReadingResult): boolean {
  if (!r.isIngredientList) return true;
  const items = parseIngredients(r.ingredientsEn).items.map((i) => i.text);
  return items.length > 0 && foreignIngredientLanguage(items) === null;
}

export type LabelReaderProvider = "anthropic" | "fixture" | "none";

export function labelReaderProvider(): LabelReaderProvider {
  const v = process.env.LABEL_READER;
  return v === "anthropic" || v === "fixture" ? v : "none";
}

/** Null when nothing is read: no provider, an empty label, or a reading that can't be used. */
export async function readLabelText(label: LabelText, provider: LabelReaderProvider = labelReaderProvider()): Promise<LabelReadingResult | null> {
  if (!label.ingredientsText.trim()) return null;
  let r: LabelReadingResult | null = null;
  if (provider === "fixture") {
    const hit = FIXTURE_READINGS[label.ingredientsText.trim()];
    r = hit ? { ...hit, model: "fixture" } : null;
  } else if (provider === "anthropic") r = await readWithClaude(label);
  return r && usable(r) ? r : null;
}
