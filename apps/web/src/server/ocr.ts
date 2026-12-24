import "server-only";
import { z } from "zod";
import { COLUMN_FIELDS, columnMismatches, columnsDisagree, type ColumnField, type ColumnValues } from "@nutrilens/rules";
import { askForJson } from "./ai";
import { config } from "./config";

/**
 * Reads label text from photos: product submissions (F16) and the label check on /scan/label.
 * Providers:
 * - "anthropic": Claude vision (AI_MODEL, see ai.ts) with structured JSON output.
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
/** The other column of the nutrition table, read only to check the first one against it. */
const OtherColumn = z.object(Object.fromEntries(COLUMN_FIELDS.map((f) => [f, z.string().nullable()])) as Record<ColumnField, z.ZodNullable<z.ZodString>>);
const Schema = z.object({
  ...(Object.fromEntries(OCR_FIELDS.map((f) => [f, Field])) as Record<OcrField, typeof Field>),
  perServing: OtherColumn,
});

/** Confidence given to a value the label's two columns contradict: always below LOW_CONFIDENCE. */
const CONTRADICTED = 0.4;

const toNumber = (v: string | null | undefined): number | null => {
  if (typeof v !== "string") return null;
  const m = /^\s*<?\s*(\d+(?:[.,]\d+)?)/.exec(v);
  return m ? Number(m[1]!.replace(",", ".")) : null;
};

/**
 * Checks what was read against the label's other column: a per-serving value should be the
 * per-100 value × serving size / 100. A value that doesn't fit was misread or taken from the
 * wrong column, so it is marked for the person to check instead of becoming a result (a
 * tester's "9.3 g sugar" was the serving column; the pack's per 100 g said 23 g). When most
 * values don't fit, the column or the serving size is what's wrong, and those are marked too.
 */
export function crossCheckColumns(read: OcrResult, perServing: Partial<Record<ColumnField, string | null>>): OcrResult {
  const basis = read.basis?.value;
  if (basis !== "100g" && basis !== "100ml") return read;
  const numbers = (get: (f: ColumnField) => string | null | undefined): ColumnValues => Object.fromEntries(COLUMN_FIELDS.map((f) => [f, toNumber(get(f))]));
  const check = columnMismatches(numbers((f) => read[f]?.value), numbers((f) => perServing[f]), toNumber(read.servingSize?.value));
  if (!check.mismatched.length) return read;
  const out: OcrResult = { ...read };
  const doubt = (f: OcrField) => {
    const r = out[f];
    if (r) out[f] = { value: r.value, confidence: Math.min(r.confidence, CONTRADICTED) };
  };
  check.mismatched.forEach(doubt);
  if (columnsDisagree(check)) (["basis", "servingSize"] as const).forEach(doubt);
  return out;
}

const PROMPT = `You read photos of a packaged food sold in Nigeria: the front of the pack, the ingredients list, and the nutrition table.
Transcribe exactly what is printed. Do not guess, infer, translate or correct anything. If a field isn't visible or you can't read it with confidence, return null for its value.

Fields:
- name, brand: as printed on the front.
- packSize: the net weight or volume as a number in g or ml (convert kg/l/cl), e.g. "70".
- ingredientsText: the full ingredients list, word for word, keeping brackets and percentages, plus any "Allergy advice" or "Contains" line.
- mayContain: the "may contain" / traces statement, word for word, or null.
- basis: "100g", "100ml" or "serving": the column you read the nutrition values from. Prefer the per-100 column when there is one. Read the column's heading to decide; never mix values from two columns.
- servingSize: the serving size as a number in g or ml, if printed (for example in the heading of the per-serving column: "per 40 g serving" is "40").
- energyKcal, energyKj, fat, saturates, sugars, salt, sodium, carbs, protein, fibre: numbers only from the chosen column, using a dot for decimals. Sodium in grams (convert mg). Leave salt null if only sodium is printed, and the reverse.
- perServing: only when basis is "100g" or "100ml" and the table also has a per-serving column: the same ten nutrition values as printed in that per-serving column (same rules, no confidence). Use the column for the product on its own, not one "with milk" or "as prepared", and not a "% daily value" or "% RI" column. Null for every value when there is no such column or basis is "serving". Never calculate these: transcribe them.

confidence: 0 to 1, how sure you are that the value is exactly what's printed. Use below 0.8 for anything blurred, cut off, glared or ambiguous (for example 1.2 that could be 12).`;

async function readWithClaude(photos: OcrPhoto[]): Promise<OcrResult> {
  const content: import("@anthropic-ai/sdk").Anthropic.Beta.BetaContentBlockParam[] = [];
  for (const p of photos) {
    content.push({ type: "text", text: `Photo: ${p.slot}` });
    content.push({ type: "image", source: { type: "base64", media_type: p.mediaType, data: p.data.toString("base64") } });
  }
  content.push({ type: "text", text: PROMPT });
  // Transcription accuracy matters (allergens), so think carefully.
  const answer = await askForJson({ schema: Schema, content, effort: "high" });
  if (!answer) return {};
  const out: OcrResult = {};
  for (const f of OCR_FIELDS) {
    const v = answer.data[f];
    if (v.value !== null && v.value.trim()) out[f] = { value: v.value.trim().slice(0, 4000), confidence: Math.max(0, Math.min(1, v.confidence)) };
  }
  return crossCheckColumns(out, answer.data.perServing);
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
