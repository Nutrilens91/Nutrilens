import "server-only";
import { foreignIngredientLanguage, parseIngredients } from "@nutrilens/rules";
import { eq, schema, type Db } from "@nutrilens/db";
import { getDb } from "./db";
import { labelTextHash, readLabelText, type LabelReadingResult, type LabelText } from "./label-reader";
import { audit } from "./ops";
import type { Session } from "./session";

/**
 * Stored readings of label text (label-reader.ts) and staff's decision on them.
 *
 * - "machine": a suggestion. Results use it to find a person's allergens in a list NutriLens
 *   can't read, but the product still counts as not fully checked (rules: Product.reading).
 * - "confirmed": staff compared it with the pack (and may have corrected it). The product is
 *   then read from the English text like any other.
 * - "rejected": wrong or unusable; ignored. Kept so the same text isn't read again.
 */
export type LabelReadingRow = typeof schema.labelReadings.$inferSelect;

/** Stores a machine reading. Never replaces one that is already there (staff may have decided). */
export async function storeMachineReading(db: Db, label: Pick<LabelText, "ingredientsText" | "mayContain">, r: LabelReadingResult): Promise<boolean> {
  const rows = await db
    .insert(schema.labelReadings)
    .values({
      textHash: labelTextHash(label.ingredientsText, label.mayContain),
      language: r.language,
      isIngredientList: r.isIngredientList,
      ingredientsEn: r.ingredientsEn,
      mayContainEn: r.mayContainEn,
      confidence: r.confidence,
      notes: r.notes,
      model: r.model,
      status: "machine",
    })
    .onConflictDoNothing()
    .returning({ h: schema.labelReadings.textHash });
  return rows.length > 0;
}

export async function getReading(ingredientsText: string, mayContain: string): Promise<LabelReadingRow | null> {
  const db = await getDb();
  const [r] = await db.select().from(schema.labelReadings).where(eq(schema.labelReadings.textHash, labelTextHash(ingredientsText, mayContain))).limit(1);
  return r ?? null;
}

/** Reads one label now and stores the result as a machine reading (staff's "Read this label" button). */
export async function readAndStore(label: LabelText): Promise<LabelReadingRow | null> {
  const existing = await getReading(label.ingredientsText, label.mayContain);
  if (existing) return existing;
  const r = await readLabelText(label);
  if (!r) return null;
  await storeMachineReading(await getDb(), label, r);
  return getReading(label.ingredientsText, label.mayContain);
}

export type ReviewResult = { ok: true } | { ok: false; error: string };

/**
 * Staff's decision on a reading, for one product's live label text. Confirming may correct the
 * English text; it must be a list the engine can read. People who saved or ate the product are
 * re-checked, because a confirmed list can turn "couldn't be checked" into Not suitable.
 */
export async function reviewReading(
  session: Session,
  productId: string,
  decision: "confirm" | "reject",
  edited: { ingredientsEn: string; mayContainEn: string },
): Promise<ReviewResult> {
  if (session.role !== "admin" && session.role !== "reviewer") return { ok: false, error: "Staff only." };
  const db = await getDb();
  const [row] = await db
    .select({ v: schema.productVersions })
    .from(schema.products)
    .innerJoin(schema.productVersions, eq(schema.productVersions.id, schema.products.currentVersionId))
    .where(eq(schema.products.id, productId))
    .limit(1);
  if (!row) return { ok: false, error: "This product has no live version." };
  const hash = labelTextHash(row.v.ingredientsText, row.v.mayContain);
  const [reading] = await db.select().from(schema.labelReadings).where(eq(schema.labelReadings.textHash, hash)).limit(1);
  if (!reading) return { ok: false, error: "There is no reading for this label text. It may have been edited since." };

  const ingredientsEn = edited.ingredientsEn.trim().slice(0, 6000);
  const mayContainEn = edited.mayContainEn.trim().slice(0, 600);
  if (decision === "confirm") {
    const items = parseIngredients(ingredientsEn).items.map((i) => i.text);
    if (!items.length) return { ok: false, error: "The English ingredient list is empty. Reject the reading if this isn't an ingredient list." };
    const lang = foreignIngredientLanguage(items);
    if (lang) return { ok: false, error: `The list still reads as ${lang}. Every ingredient has to be in English before it can be confirmed.` };
  }
  await db
    .update(schema.labelReadings)
    .set(
      decision === "confirm"
        ? { status: "confirmed", isIngredientList: true, ingredientsEn, mayContainEn, reviewedBy: session.userId, reviewedAt: new Date() }
        : { status: "rejected", reviewedBy: session.userId, reviewedAt: new Date() },
    )
    .where(eq(schema.labelReadings.textHash, hash));
  await audit(decision === "confirm" ? "catalogue.reading_confirmed" : "catalogue.reading_rejected", {
    actorId: session.userId,
    target: `product:${productId}`,
    metadata: { textHash: hash, language: reading.language, model: reading.model, corrected: decision === "confirm" && ingredientsEn !== reading.ingredientsEn },
  });
  // Safety alerts (H15). Lazy import: no module cycle.
  if (decision === "confirm") await (await import("./reassess")).queueReassess({ reason: "product", productIds: [productId], key: `product:${productId}:reading:${Date.now()}` });
  return { ok: true };
}
