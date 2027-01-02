import "server-only";
import { assess, generalScore, joinPrecautions, parseIngredients, plausibilityIssues, type Assessment, type HealthNeeds } from "@nutrilens/rules";
import { cleanIngredientText, cleanMayContain } from "@/lib/catalogue-quality";
import type { CatalogueProduct, IngredientChip } from "@/lib/catalogue-types";
import { parseProductInput, prepare } from "@/lib/product-form";
import { ingredientChips } from "@/lib/view";
import { searchProducts } from "./catalogue";
import { config } from "./config";
import { cleanPhoto, photoProblemText } from "./images";
import { LOW_CONFIDENCE, OCR_FIELDS, readLabel, type OcrField, type OcrPhoto } from "./ocr";
import { audit, rateLimit } from "./ops";
import { getActiveRules } from "./rules-store";
import type { Session } from "./session";

/**
 * Check a product from its label (blueprint §3.2, §4.4): for a pack with no barcode, or one
 * NutriLens doesn't have. Photos → label read by AI (ocr.ts) → the person checks what was read →
 * the SAME rules engine as every other result runs on it.
 *
 * Nothing here is stored: the photos are read in memory and dropped, and what was read travels
 * in the check page's address (label text only, never anything about the person). The result
 * is always marked provisional: read from a photo, not checked by NutriLens staff, and never
 * offered to anyone else as an option. To add the product for everyone, the person submits it.
 */

/** Every field a label check carries: what can be read from a label, plus food or drink. */
export const CHECK_FIELDS = [...OCR_FIELDS, "kind"] as const;
export type CheckField = (typeof CHECK_FIELDS)[number];
export type CheckFields = Partial<Record<CheckField, string>>;

const MAX = 4000;

export function fieldsFrom(sp: Record<string, string | string[] | undefined>): CheckFields {
  const out: CheckFields = {};
  for (const f of CHECK_FIELDS) {
    const v = sp[f];
    if (typeof v === "string" && v.trim()) out[f] = v.slice(0, MAX);
  }
  return out;
}

/** Fields the AI wasn't sure about, from the check page's address. */
export function lowFrom(sp: Record<string, string | string[] | undefined>): OcrField[] {
  const raw = typeof sp.low === "string" ? sp.low.split(",") : [];
  return raw.filter((f): f is OcrField => (OCR_FIELDS as readonly string[]).includes(f));
}

export function checkHref(fields: CheckFields, low: readonly string[] = [], extra: Record<string, string> = {}): string {
  const q = new URLSearchParams();
  for (const f of CHECK_FIELDS) if (fields[f]) q.set(f, fields[f]!);
  if (low.length) q.set("low", low.join(","));
  for (const [k, v] of Object.entries(extra)) q.set(k, v);
  return `/scan/label/check?${q.toString()}`;
}

export type ReadResult = { ok: true; fields: CheckFields; low: OcrField[]; read: boolean } | { ok: false; code: "limit" | "photo"; error: string };

/** Reads the photos (in memory only) into fields for the person to check. */
export async function readLabelPhotos(session: Session, photos: { slot: OcrPhoto["slot"]; data: Buffer }[]): Promise<ReadResult> {
  if (!(await rateLimit(`labelcheck:${session.userId}`, config.labelChecksPerDay, 86_400)))
    return { ok: false, code: "limit", error: "You've reached today's limit for label checks. Please try again tomorrow." };
  const results = await Promise.all(photos.map(async (p) => ({ slot: p.slot, c: await cleanPhoto(p.data, config.submissions.maxPhotoBytes) })));
  const cleaned: OcrPhoto[] = [];
  for (const { slot, c } of results) {
    if (typeof c === "string") return { ok: false, code: "photo", error: `${slot} photo: ${photoProblemText(c)}` };
    cleaned.push({ slot, data: c.data, mediaType: "image/webp" });
  }
  let ocr: Awaited<ReturnType<typeof readLabel>> = {};
  let failed = false;
  try {
    ocr = await readLabel(cleaned);
  } catch {
    failed = true; // The person types what they see instead.
  }
  const fields: CheckFields = {};
  const low: OcrField[] = [];
  for (const f of OCR_FIELDS) {
    const r = ocr[f];
    if (!r) continue;
    fields[f] = r.value.slice(0, MAX);
    if (r.confidence < LOW_CONFIDENCE) low.push(f);
  }
  const read = Object.keys(fields).length > 0;
  // Counters only: no product, no fields.
  await audit("label_check.read", { actorId: session.userId, metadata: { fields: Object.keys(fields).length, low: low.length, failed, provider: config.ocrProvider } });
  return { ok: true, fields, low, read };
}

/**
 * The fields as a product the rules engine can assess. Missing name or brand don't stop a
 * check (the engine needs the label, not the name); anything else the form would reject does.
 */
export function provisionalProduct(fields: CheckFields): { ok: true; product: CatalogueProduct } | { ok: false; errors: string[] } {
  const basis = fields.basis ?? "";
  const kind = fields.kind === "drink" || fields.kind === "food" ? fields.kind : basis === "100ml" ? "drink" : "food";
  const parsed = parseProductInput(
    {
      ...fields,
      name: fields.name || "Product from your photo",
      brand: fields.brand || "Brand not read",
      kind,
      // Values with no column chosen are per 100 g/ml, as most Nigerian labels print them.
      basis: basis || (kind === "drink" ? "100ml" : "100g"),
    },
    { allowUncategorised: true },
  );
  if (!parsed.ok) return parsed;
  const v = parsed.value;
  const prep = prepare(v);
  // As the catalogue reads a list (catalogue.ts toProduct): label boilerplate isn't an ingredient.
  const text = cleanIngredientText(v.ingredientsText);
  const parsedText = text ? parseIngredients(text) : null;
  const product: CatalogueProduct = {
    id: "label-check",
    name: v.name,
    brand: v.brand,
    categoryId: v.categoryId,
    categoryName: "Not known",
    kind: v.kind,
    packSize: v.packSize ?? 0,
    verified: false,
    trust: "community",
    // The person is holding the pack in Nigeria.
    soldInNigeria: true,
    completeness: prep.completeness,
    ingredients: parsedText ? parsedText.items.map((i) => i.text) : [],
    allergyAdvice: parsedText?.advice ?? "",
    mayContain: cleanMayContain(joinPrecautions(v.mayContain, parsedText?.mayContain)),
    // Nobody has checked the allergen statements against the pack.
    allergensReviewed: false,
    nutr: prep.normalised.nutr,
    carbs_g: prep.normalised.carbs_g,
    protein_g: prep.normalised.protein_g,
    fibre_g: prep.normalised.fibre_g,
    servingSize: v.servingSize,
    extra: prep.normalised.extra,
    unitGuessed: prep.normalised.unitGuessed,
    dataIssues: prep.normalised.problems,
    barcode: null,
    status: "pending",
    source: "nutrilens",
    versionId: "label-check",
    versionNo: 0,
    notes: ["Read from your photo. NutriLens staff haven't checked it.", ...prep.normalised.notes],
    sourceRef: null,
  };
  // Values that can't be right (sugar above carbohydrate, a misread decimal) mean no score.
  const issues = [...new Set([...(product.dataIssues ?? []), ...plausibilityIssues(product, [])])];
  return { ok: true, product: { ...product, dataIssues: issues } };
}

export interface LabelCheck {
  product: CatalogueProduct;
  assessment: Assessment;
  generalScore: number | null;
  chips: IngredientChip[];
  rulesVersion: string;
}

export async function assessLabel(product: CatalogueProduct, needs: HealthNeeds): Promise<LabelCheck> {
  const rules = await getActiveRules();
  return {
    product,
    assessment: assess(product, needs, rules),
    generalScore: generalScore(product, rules),
    chips: ingredientChips(product, needs, rules),
    rulesVersion: rules.version,
  };
}

/** Catalogue products that may be the same one, to offer their checked records instead. */
export async function possibleMatches(fields: CheckFields): Promise<CatalogueProduct[]> {
  const q = `${fields.brand ?? ""} ${fields.name ?? ""}`.trim();
  if (q.length < 3) return [];
  try {
    return (await searchProducts(q, undefined, 3)).products;
  } catch {
    return [];
  }
}
