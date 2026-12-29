import "server-only";
import { randomUUID } from "node:crypto";
import { labelFlags, NUTRIENTS, unusualForCategory, type NutrientKey } from "@nutrilens/rules";
import { and, desc, eq, gte, inArray, isNull, ne, schema, sql, withStaff, withSystem, withUser, type PhotoSlot, type SubmissionStatus, type Tx } from "@nutrilens/db";
import { parseProductInput, prepare } from "@/lib/product-form";
import { getProduct } from "./catalogue";
import { config } from "./config";
import { getDb } from "./db";
import { cleanPhoto, photoProblemText } from "./images";
import { enqueue, registerJob } from "./jobs";
import { LOW_CONFIDENCE, OCR_FIELDS, readLabel, type OcrPhoto } from "./ocr";
import { audit, rateLimit } from "./ops";
import type { Session } from "./session";
import { storage } from "./storage";

/**
 * Product submissions (F16), the submitter's side. Photos → text read automatically →
 * the submitter checks every field (flagged ones highlighted) → review queue.
 * Pending products are visible only to their submitter and are never scored (D3).
 */

export const SLOTS: readonly Exclude<PhotoSlot, "report">[] = ["front", "ingredients", "nutrition"];
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Thrown inside a transaction to roll it back when the submission changed meanwhile. */
const STALE = new Error("stale submission");

export type Flag = { field: string; message: string };

/** Approval record → daily limit (S1). New submitters get the standard limit. */
export function submitterLimit(approved: number, rejected: number, base = config.submissions.dailyLimit): number {
  const decided = approved + rejected;
  if (decided < 5) return base;
  const rate = approved / decided;
  if (rate < 0.3) return Math.max(1, Math.floor(base / 5));
  if (rate >= 0.8) return base * 2;
  return base;
}

export async function submitterRecord(userId: string) {
  const db = await getDb();
  const rows = await withSystem(db, (tx) =>
    tx
      .select({ status: schema.submissions.status, n: sql<number>`count(*)` })
      .from(schema.submissions)
      .where(eq(schema.submissions.userId, userId))
      .groupBy(schema.submissions.status),
  );
  const get = (s: SubmissionStatus) => Number(rows.find((r) => r.status === s)?.n ?? 0);
  return { approved: get("approved") + get("duplicate"), rejected: get("rejected"), total: rows.reduce((t, r) => t + Number(r.n), 0) };
}

export type SubmitErrorCode = "suspended" | "exists" | "limit" | "photos_missing" | "photo" | "upload" | "captcha" | "barcode";
export type CreateResult =
  | { ok: true; id: string }
  | { ok: false; code: SubmitErrorCode; error: string; existingProductId?: string };

/** Stores cleaned photos and starts reading them. */
export async function createSubmission(session: Session, input: { barcode: string | null; photos: { slot: string; data: Buffer }[] }): Promise<CreateResult> {
  const db = await getDb();
  const [me] = await db.select({ suspended: schema.users.submittingSuspendedAt }).from(schema.users).where(eq(schema.users.id, session.userId)).limit(1);
  if (me?.suspended) return { ok: false, code: "suspended", error: "Your account can't submit products at the moment. Contact us if you think this is a mistake." };

  // Duplicate check (D6), step 1: we already have this barcode → report a problem instead.
  if (input.barcode) {
    const [p] = await db
      .select({ id: schema.products.id })
      .from(schema.products)
      .where(and(eq(schema.products.barcode, input.barcode), isNull(schema.products.mergedIntoId), inArray(schema.products.status, ["verified", "unverified", "pending"])))
      .limit(1);
    if (p) return { ok: false, code: "exists", error: "We already have a product with this barcode.", existingProductId: p.id };
  }

  const rec = await submitterRecord(session.userId);
  const limit = submitterLimit(rec.approved, rec.rejected);
  const limitError = { ok: false as const, code: "limit" as const, error: `You can send up to ${limit} products a day. Thank you; please try again tomorrow.` };

  const photos = input.photos.filter((p) => (SLOTS as readonly string[]).includes(p.slot) && p.data.length);
  if (!SLOTS.every((s) => photos.some((p) => p.slot === s))) return { ok: false, code: "photos_missing", error: "Add all three photos: the front, the ingredients and the nutrition table." };

  // Photo processing is costly, so attempts have their own (looser) limit. A day's submission
  // slot is only used once the photos pass (finding F-07).
  if (!(await rateLimit(`submit-try:${session.userId}`, limit * 3 + 5, 86_400))) return limitError;
  const cleaned: { slot: PhotoSlot; data: Buffer; width: number; height: number }[] = [];
  for (const p of photos) {
    const c = await cleanPhoto(p.data, config.submissions.maxPhotoBytes);
    if (typeof c === "string") return { ok: false, code: "photo", error: `${p.slot[0]!.toUpperCase()}${p.slot.slice(1)} photo: ${photoProblemText(c)}` };
    cleaned.push({ slot: p.slot as PhotoSlot, ...c });
  }
  if (!(await rateLimit(`submit:${session.userId}`, limit, 86_400))) return limitError;

  const keys: string[] = [];
  try {
    const id = await withUser(db, session.userId, async (tx) => {
      const [s] = await tx.insert(schema.submissions).values({ userId: session.userId, barcode: input.barcode }).returning({ id: schema.submissions.id });
      for (const c of cleaned) {
        const key = `photos/${randomUUID()}.webp`;
        await storage().put(key, c.data, "image/webp");
        keys.push(key);
        await tx.insert(schema.photos).values({
          userId: session.userId,
          submissionId: s!.id,
          slot: c.slot,
          storageKey: key,
          width: c.width,
          height: c.height,
          bytes: c.data.length,
        });
      }
      return s!.id;
    });
    await audit("submission.created", { actorId: session.userId, target: `submission:${id}`, metadata: { barcode: input.barcode } });
    await enqueue("submission.read_label", { submissionId: id }, `ocr:${id}`);
    return { ok: true, id };
  } catch (e) {
    for (const k of keys) await storage().delete(k).catch(() => {});
    throw e;
  }
}

// ---------------------------------------------------------------- reading the label (job)

const NUTRIENT_OF: Partial<Record<string, NutrientKey>> = { energyKcal: "energy_kcal", fat: "fat_g", saturates: "saturates_g", sugars: "sugars_g", salt: "salt_g" };

/** Flags for the current field values: implausible (D2), low confidence, and unusual for the category. */
export async function computeFlags(fields: Record<string, string>, ocr: Record<string, { value: string; confidence: number }> | null): Promise<Flag[]> {
  const flags: Flag[] = [];
  const parsed = parseProductInput({ ...fields, kind: fields.kind || "food", basis: fields.basis || "100g", name: fields.name || "x", brand: fields.brand || "x" }, { allowUncategorised: true });
  if (parsed.ok) {
    const v = parsed.value;
    flags.push(...labelFlags({ kind: v.kind, basis: v.basis, servingSize: v.servingSize, ...v.label }));
    if (v.categoryId !== "uncategorised") {
      const prep = prepare(v);
      const db = await getDb();
      const [cat] = await db.select().from(schema.categories).where(eq(schema.categories.id, v.categoryId)).limit(1);
      const rows = await db
        .select({ v: schema.productVersions })
        .from(schema.products)
        .innerJoin(schema.productVersions, eq(schema.productVersions.id, schema.products.currentVersionId))
        .where(and(eq(schema.products.categoryId, v.categoryId), eq(schema.products.status, "verified"), isNull(schema.products.mergedIntoId)))
        .limit(500);
      const col: Record<NutrientKey, keyof typeof schema.productVersions.$inferSelect> = {
        energy_kcal: "energyKcal", fat_g: "fatG", saturates_g: "saturatesG", sugars_g: "sugarsG", salt_g: "saltG",
      };
      for (const n of NUTRIENTS) {
        const values = rows.map((r) => r.v[col[n]]).filter((x): x is number => typeof x === "number");
        const msg = unusualForCategory(n, prep.normalised.nutr[n], values, cat?.name ?? "products");
        const field = Object.entries(NUTRIENT_OF).find(([, k]) => k === n)?.[0] ?? n;
        if (msg && !flags.some((f) => f.field === field)) flags.push({ field, message: msg });
      }
    }
  }
  for (const [field, r] of Object.entries(ocr ?? {})) {
    if (r.confidence < LOW_CONFIDENCE && fields[field] === r.value && !flags.some((f) => f.field === field))
      flags.push({ field, message: "The photo was hard to read here. Check it against the pack." });
  }
  return flags;
}

/** Duplicate check (D6), step 2: same barcode in another submission, or a similar name + brand. */
async function duplicateCandidates(barcode: string | null, fields: Record<string, string>, submissionId: string) {
  const db = await getDb();
  const out: { productId: string; name: string; brand: string; reason: string }[] = [];
  const term = `${fields.name ?? ""} ${fields.brand ?? ""}`.trim().toLowerCase();
  if (term.length >= 3) {
    const score = sql<number>`word_similarity(${term}, ${schema.products.searchText})`;
    const rows = await db
      .select({ id: schema.products.id, v: schema.productVersions, score })
      .from(schema.products)
      .innerJoin(schema.productVersions, eq(schema.productVersions.id, schema.products.currentVersionId))
      // An archived product isn't "already in NutriLens": it is what a submission brings back.
      .where(and(isNull(schema.products.mergedIntoId), inArray(schema.products.status, ["verified", "unverified", "pending"]), sql`${score} > 0.5`))
      .orderBy(sql`${score} DESC`)
      .limit(5);
    for (const r of rows) {
      const sameSize = fields.packSize && r.v.packSize !== null && Math.abs(Number(fields.packSize) - r.v.packSize) < 1;
      out.push({ productId: r.id, name: r.v.name, brand: r.v.brand, reason: sameSize ? "Similar name and brand, same pack size" : "Similar name and brand" });
    }
  }
  if (barcode) {
    const others = await withSystem(db, (tx) =>
      tx
        .select({ id: schema.submissions.id })
        .from(schema.submissions)
        .where(and(eq(schema.submissions.barcode, barcode), ne(schema.submissions.id, submissionId), inArray(schema.submissions.status, ["needs_check", "submitted", "needs_fix"])))
        .limit(3),
    );
    for (const o of others) out.push({ productId: "", name: `Submission ${o.id.slice(0, 8)}`, brand: "", reason: "Another submission with the same barcode" });
  }
  return out;
}

registerJob("submission.read_label", async (payload) => {
  const id = String(payload.submissionId ?? "");
  if (!ID.test(id)) return;
  const db = await getDb();
  const loaded = await withSystem(db, async (tx) => {
    const [s] = await tx.select().from(schema.submissions).where(eq(schema.submissions.id, id)).limit(1);
    const ph = await tx.select().from(schema.photos).where(eq(schema.photos.submissionId, id));
    return { s, ph };
  });
  if (!loaded.s || loaded.s.status !== "processing") return;
  const photos: OcrPhoto[] = [];
  for (const p of loaded.ph) {
    const data = await storage().get(p.storageKey);
    if (data && p.slot !== "report" && p.moderation !== "removed") photos.push({ slot: p.slot, data, mediaType: "image/webp" });
  }
  let ocr: Awaited<ReturnType<typeof readLabel>> = {};
  let ocrFailed = false;
  try {
    ocr = await readLabel(photos);
  } catch {
    ocrFailed = true; // The submitter types the fields instead.
  }
  const fields: Record<string, string> = {};
  for (const f of OCR_FIELDS) if (ocr[f]) fields[f] = ocr[f]!.value;
  const flags = await computeFlags(fields, ocr);
  const dupes = await duplicateCandidates(loaded.s.barcode, fields, id);
  await withSystem(db, (tx) =>
    tx
      .update(schema.submissions)
      .set({ status: "needs_check", fields, ocr, flags, duplicateCandidates: dupes, updatedAt: new Date() })
      .where(and(eq(schema.submissions.id, id), eq(schema.submissions.status, "processing"))),
  );
  await audit("submission.label_read", { target: `submission:${id}`, metadata: { fields: Object.keys(fields).length, failed: ocrFailed, provider: config.ocrProvider } });
});

// ---------------------------------------------------------------- submitter actions

export async function listMySubmissions(session: Session) {
  const db = await getDb();
  return withUser(db, session.userId, (tx) => tx.select().from(schema.submissions).orderBy(desc(schema.submissions.createdAt)).limit(50));
}

export async function getMySubmission(session: Session, id: string) {
  if (!ID.test(id)) return null;
  const db = await getDb();
  return withUser(db, session.userId, async (tx) => {
    const [s] = await tx.select().from(schema.submissions).where(eq(schema.submissions.id, id)).limit(1);
    if (!s) return null;
    const ph = await tx.select().from(schema.photos).where(and(eq(schema.photos.submissionId, id), ne(schema.photos.moderation, "removed")));
    return { submission: s, photos: ph };
  });
}

export type ConfirmResult = { ok: true } | { ok: false; errors: string[] };

/**
 * The submitter checks the fields and sends it to the review queue. Also used to resubmit
 * after "fix requested", optionally with replacement photos.
 */
export async function confirmSubmission(
  session: Session,
  id: string,
  fields: Record<string, string>,
  revision: number,
  replacements: { slot: string; data: Buffer }[] = [],
): Promise<ConfirmResult> {
  const current = await getMySubmission(session, id);
  if (!current) return { ok: false, errors: ["Not found."] };
  const s = current.submission;
  if (s.status !== "needs_check" && s.status !== "needs_fix") return { ok: false, errors: ["This submission can't be changed now."] };
  if (s.revision !== revision) return { ok: false, errors: ["This page is out of date. Reload it and try again."] };

  const keep: Record<string, string> = {};
  for (const k of [...OCR_FIELDS, "categoryId", "kind"]) if (typeof fields[k] === "string") keep[k] = fields[k]!.slice(0, 4000);
  const parsed = parseProductInput(keep, { allowUncategorised: true });
  if (!parsed.ok) return { ok: false, errors: parsed.errors };

  const cleaned: { slot: PhotoSlot; data: Buffer; width: number; height: number }[] = [];
  for (const r of replacements.filter((x) => (SLOTS as readonly string[]).includes(x.slot) && x.data.length)) {
    const c = await cleanPhoto(r.data, config.submissions.maxPhotoBytes);
    if (typeof c === "string") return { ok: false, errors: [`${r.slot} photo: ${photoProblemText(c)}`] };
    cleaned.push({ slot: r.slot as PhotoSlot, ...c });
  }

  const flags = await computeFlags(keep, s.ocr);
  const db = await getDb();
  const removedKeys: string[] = [];
  const newKeys: string[] = [];
  try {
    await withUser(db, session.userId, async (tx) => {
      // Claim the revision first: if the page is stale, nothing below happens.
      const updated = await tx
        .update(schema.submissions)
        .set({ fields: keep, flags, status: "submitted", revision: s.revision + 1, reviewerMessage: s.status === "needs_fix" ? s.reviewerMessage : null, updatedAt: new Date() })
        .where(and(eq(schema.submissions.id, id), eq(schema.submissions.revision, revision), inArray(schema.submissions.status, ["needs_check", "needs_fix"])))
        .returning({ id: schema.submissions.id });
      if (!updated.length) throw STALE;
      for (const c of cleaned) {
        // Whatever is in this slot now (a photo may have been replaced since the page loaded).
        const old = await tx
          .delete(schema.photos)
          .where(and(eq(schema.photos.submissionId, id), eq(schema.photos.slot, c.slot)))
          .returning({ storageKey: schema.photos.storageKey });
        removedKeys.push(...old.map((o) => o.storageKey));
        const key = `photos/${randomUUID()}.webp`;
        newKeys.push(key);
        await storage().put(key, c.data, "image/webp");
        await tx.insert(schema.photos).values({ userId: session.userId, submissionId: id, slot: c.slot, storageKey: key, width: c.width, height: c.height, bytes: c.data.length });
      }
    });
  } catch (e) {
    // Rolled back: the new files have no rows (finding F-07); the old ones are still in use.
    for (const k of newKeys) await storage().delete(k).catch(() => {});
    if (e === STALE) return { ok: false, errors: ["This page is out of date. Reload it and try again."] };
    throw e;
  }
  for (const k of removedKeys) await storage().delete(k).catch(() => {});
  await audit(s.status === "needs_fix" ? "submission.resubmitted" : "submission.confirmed", {
    actorId: session.userId,
    target: `submission:${id}`,
    metadata: { flags: flags.length, replacedPhotos: cleaned.map((c) => c.slot) },
  });
  return { ok: true };
}

export async function withdrawSubmission(session: Session, id: string): Promise<boolean> {
  if (!ID.test(id)) return false;
  const db = await getDb();
  const rows = await withUser(db, session.userId, (tx) =>
    tx
      .update(schema.submissions)
      .set({ status: "withdrawn", updatedAt: new Date(), claimedBy: null, claimedUntil: null })
      .where(and(eq(schema.submissions.id, id), inArray(schema.submissions.status, ["processing", "needs_check", "submitted", "needs_fix"])))
      .returning({ id: schema.submissions.id }),
  );
  if (rows.length) await audit("submission.withdrawn", { actorId: session.userId, target: `submission:${id}` });
  return rows.length > 0;
}

// ---------------------------------------------------------------- reports (F17)

export const REPORT_KINDS = ["label_differs", "wrong_nutrition", "allergen_missing", "other"] as const;

export async function createReport(
  session: Session,
  input: { productId: string; kind: string; note: string; photo: Buffer | null },
): Promise<{ ok: true; id: string } | { ok: false; code: "kind" | "not_found" | "limit" | "details" | "photo"; error: string }> {
  if (!(REPORT_KINDS as readonly string[]).includes(input.kind)) return { ok: false, code: "kind", error: "Choose what's wrong." };
  const product = await getProduct(input.productId);
  if (!product) return { ok: false, code: "not_found", error: "Product not found." };
  if (!(await rateLimit(`report:${session.userId}`, 20, 86_400))) return { ok: false, code: "limit", error: "You've sent a lot of reports today. Please try again tomorrow." };
  const note = input.note.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim().slice(0, 1000);
  if (input.kind === "other" && note.length < 5) return { ok: false, code: "details", error: "Tell us what's wrong." };
  let photo: Awaited<ReturnType<typeof cleanPhoto>> | null = null;
  if (input.photo?.length) {
    photo = await cleanPhoto(input.photo, config.submissions.maxPhotoBytes);
    if (typeof photo === "string") return { ok: false, code: "photo", error: photoProblemText(photo) };
  }
  const db = await getDb();
  const id = await withUser(db, session.userId, async (tx) => {
    const [r] = await tx
      .insert(schema.reports)
      .values({ userId: session.userId, productId: product.id, productVersionId: product.versionId, kind: input.kind as (typeof REPORT_KINDS)[number], note })
      .returning({ id: schema.reports.id });
    if (photo && typeof photo !== "string") {
      const key = `photos/${randomUUID()}.webp`;
      await storage().put(key, photo.data, "image/webp");
      await tx.insert(schema.photos).values({ userId: session.userId, reportId: r!.id, slot: "report", storageKey: key, width: photo.width, height: photo.height, bytes: photo.data.length });
    }
    return r!.id;
  });
  await audit("report.created", { actorId: session.userId, target: `report:${id}`, metadata: { productId: product.id, kind: input.kind } });
  return { ok: true, id };
}

export async function listMyReports(session: Session) {
  const db = await getDb();
  return withUser(db, session.userId, (tx) => tx.select().from(schema.reports).orderBy(desc(schema.reports.createdAt)).limit(50));
}

// ---------------------------------------------------------------- retention (daily)

/**
 * Photos of rejected, withdrawn and duplicate submissions, and of resolved or dismissed reports
 * (finding F-06), go after the retention period.
 */
export async function deleteExpiredPhotos(): Promise<number> {
  const db = await getDb();
  const cutoff = new Date(Date.now() - config.submissions.photoRetentionDays * 86_400_000);
  const rows = await withSystem(db, async (tx) => {
    const fromSubmissions = await tx
      .select({ id: schema.photos.id, key: schema.photos.storageKey })
      .from(schema.photos)
      .innerJoin(schema.submissions, eq(schema.submissions.id, schema.photos.submissionId))
      .where(and(inArray(schema.submissions.status, ["rejected", "withdrawn", "duplicate"]), gte(sql`${cutoff}::timestamptz`, schema.submissions.updatedAt)))
      .limit(500);
    const fromReports = await tx
      .select({ id: schema.photos.id, key: schema.photos.storageKey })
      .from(schema.photos)
      .innerJoin(schema.reports, eq(schema.reports.id, schema.photos.reportId))
      .where(and(inArray(schema.reports.status, ["resolved", "dismissed"]), gte(sql`${cutoff}::timestamptz`, sql`coalesce(${schema.reports.decidedAt}, ${schema.reports.createdAt})`)))
      .limit(500);
    return [...fromSubmissions, ...fromReports];
  });
  for (const r of rows) {
    await storage().delete(r.key).catch(() => {});
    await withSystem(db, (tx) => tx.delete(schema.photos).where(eq(schema.photos.id, r.id)));
  }
  if (rows.length) await audit("photos.retention_deleted", { metadata: { count: rows.length } });
  return rows.length;
}

/** Replace one photo of a submission that's waiting for the submitter (needs_check / needs_fix). */
export async function replacePhoto(session: Session, id: string, slot: string, data: Buffer): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!(SLOTS as readonly string[]).includes(slot)) return { ok: false, error: "Unknown photo." };
  const current = await getMySubmission(session, id);
  if (!current || !["needs_check", "needs_fix"].includes(current.submission.status)) return { ok: false, error: "This submission can't be changed now." };
  const c = await cleanPhoto(data, config.submissions.maxPhotoBytes);
  if (typeof c === "string") return { ok: false, error: photoProblemText(c) };
  const db = await getDb();
  const key = `photos/${randomUUID()}.webp`;
  await storage().put(key, c.data, "image/webp");
  let old: { id: string; storageKey: string }[] = [];
  try {
    await withUser(db, session.userId, async (tx) => {
      // Re-check inside the transaction: the submission may have moved on since it was read.
      const [still] = await tx
        .select({ id: schema.submissions.id })
        .from(schema.submissions)
        .where(and(eq(schema.submissions.id, id), inArray(schema.submissions.status, ["needs_check", "needs_fix"])))
        .for("update");
      if (!still) throw STALE;
      // Whatever is in this slot now (not what the page saw), so no row is left behind.
      old = await tx
        .delete(schema.photos)
        .where(and(eq(schema.photos.submissionId, id), eq(schema.photos.slot, slot as PhotoSlot)))
        .returning({ id: schema.photos.id, storageKey: schema.photos.storageKey });
      await tx.insert(schema.photos).values({ userId: session.userId, submissionId: id, slot: slot as PhotoSlot, storageKey: key, width: c.width, height: c.height, bytes: c.data.length });
    });
  } catch (e) {
    await storage().delete(key).catch(() => {});
    if (e === STALE) return { ok: false, error: "This submission can't be changed now." };
    throw e;
  }
  for (const o of old) await storage().delete(o.storageKey).catch(() => {});
  await audit("submission.photo_replaced", { actorId: session.userId, target: `submission:${id}`, metadata: { slot } });
  return { ok: true };
}

/** Photo bytes, if this person may see it: its owner, or staff (checked by Postgres). */
export async function photoFor(session: Session, photoId: string): Promise<Buffer | null> {
  if (!ID.test(photoId)) return null;
  const db = await getDb();
  const q = (tx: Tx) => tx.select().from(schema.photos).where(eq(schema.photos.id, photoId)).limit(1);
  // Staff access needs fresh two-step verification, like every other staff path.
  const staff = (session.role === "admin" || session.role === "reviewer") && session.mfaFresh;
  const [p] = staff ? await withStaff(db, session.userId, q) : await withUser(db, session.userId, q);
  if (!p || p.moderation === "removed") return null;
  return storage().get(p.storageKey);
}
