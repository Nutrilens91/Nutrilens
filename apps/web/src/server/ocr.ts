import "server-only";
import { z } from "zod";
import { config } from "./config";

/**
 * Reads label text from submission photos (F16). Providers:
 * - "anthropic": Claude vision (claude-opus-5-5) with structured JSON output.
 * - "fixture": fixed values for tests (no network).
 * - "none": nothing is prefilled; the submitter types the fields.
 * Whatever the provider says is a *suggestion*: the submitter confirms every field, low
 * confidence and implausible values are flagged, and a reviewer checks against the photos.
 * Photos sent to a provider contain packaging only; never health data.
 */

export const OCR_FIELDS = [
  "name", "brand", "packSize", "ingredientsText", "mayContain", "basis", "servingSize",
  "energyKcal", "energyKj", "fat", "saturates", "sugars", "salt", "sodium", "carbs", "protein", "fibre",
] as const;
export type OcrField = (typeof OCR_FIELDS)[number];
export type OcrResult = Partial<Record<OcrField, { value: string; confidence: number }>>;

export interface OcrPhoto {
  slot: "front" | "ingredients" | "nutrition";
  data: Buffer;
  mediaType: "image/webp";
}

/** Below this, the field is flagged "check this" for the submitter. */
export const LOW_CONFIDENCE = 0.8;

const Field = z.object({ value: z.string().nullable(), confidence: z.number() });
const Schema = z.object(Object.fromEntries(OCR_FIELDS.map((f) => [f, Field])) as Record<OcrField, typeof Field>);

const PROMPT = `You read photos of a packaged food sold in Nigeria: the front of the pack, the ingredients list, and the nutrition table.
Transcribe exactly what is printed. Do not guess, infer, translate or correct anything. If a field isn't visible or you can't read it with confidence, return null for its value.

Fields:
- name, brand: as printed on the front.
- packSize: the net weight or volume as a number in g or ml (convert kg/l/cl), e.g. "70".
- ingredientsText: the full ingredients list, word for word, keeping brackets and percentages, plus any "Allergy advice" or "Contains" line.
- mayContain: the "may contain" / traces statement, word for word, or null.
- basis: "100g", "100ml" or "serving": the column you read the nutrition values from. Prefer the per-100 column when there is one.
- servingSize: the serving size as a number in g or ml, if printed.
- energyKcal, energyKj, fat, saturates, sugars, salt, sodium, carbs, protein, fibre: numbers only from the chosen column, using a dot for decimals. Sodium in grams (convert mg). Leave salt null if only sodium is printed, and the reverse.

confidence: 0 to 1, how sure you are that the value is exactly what's printed. Use below 0.8 for anything blurred, cut off, glared or ambiguous (for example 1.2 that could be 12).`;

async function readWithClaude(photos: OcrPhoto[]): Promise<OcrResult> {
  const Anthropic = (await import("@anthropic-ai/sdk")).default;
  const { zodOutputFormat } = await import("@anthropic-ai/sdk/helpers/zod");
  const client = new Anthropic({ timeout: 120_000, maxRetries: 2 });
  const content: import("@anthropic-ai/sdk").Anthropic.Beta.BetaContentBlockParam[] = [];
  for (const p of photos) {
    content.push({ type: "text", text: `Photo: ${p.slot}` });
    content.push({ type: "image", source: { type: "base64", media_type: p.mediaType, data: p.data.toString("base64") } });
  }
  content.push({ type: "text", text: PROMPT });

  const response = await client.beta.messages.create({
    model: "claude-opus-5-5",
    max_tokens: 16000,
    // If the safety classifier declines (very unlikely for food labels), retry on Anthropic's
    // recommended fallback model instead of failing the submission.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    // Transcription accuracy matters (allergens), so think carefully.
    output_config: { effort: "high", format: zodOutputFormat(Schema) },
    messages: [{ role: "user", content }],
  });
  if (response.stop_reason === "refusal" || response.stop_reason === "max_tokens") return {};
  const text = response.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  const parsed = Schema.safeParse(JSON.parse(text));
  if (!parsed.success) return {};
  const out: OcrResult = {};
  for (const f of OCR_FIELDS) {
    const v = parsed.data[f];
    if (v.value !== null && v.value.trim()) out[f] = { value: v.value.trim().slice(0, 4000), confidence: Math.max(0, Math.min(1, v.confidence)) };
  }
  return out;
}

/** Fixed result for e2e tests: a plausible label with one deliberately misread value (sugars). */
export const FIXTURE_OCR: OcrResult = {
  name: { value: "Coconut Biscuits", confidence: 0.97 },
  brand: { value: "Fixture Bakery", confidence: 0.95 },
  packSize: { value: "100", confidence: 0.9 },
  ingredientsText: { value: "Wheat flour, sugar, vegetable fat (palm), desiccated coconut (8%), raising agent (E500), salt, emulsifier (soy lecithin)", confidence: 0.92 },
  mayContain: { value: "May contain milk", confidence: 0.88 },
  basis: { value: "100g", confidence: 0.95 },
  energyKcal: { value: "480", confidence: 0.93 },
  fat: { value: "20", confidence: 0.9 },
  saturates: { value: "11", confidence: 0.9 },
  sugars: { value: "260", confidence: 0.55 },
  salt: { value: "0.6", confidence: 0.9 },
  carbs: { value: "68", confidence: 0.9 },
  protein: { value: "6", confidence: 0.9 },
};

export async function readLabel(photos: OcrPhoto[]): Promise<OcrResult> {
  if (!photos.length) return {};
  if (config.ocrProvider === "fixture") return FIXTURE_OCR;
  if (config.ocrProvider === "anthropic") return readWithClaude(photos);
  return {};
}
