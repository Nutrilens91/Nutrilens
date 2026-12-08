import "server-only";
import { and, asc, desc, eq, isNull, lt, or, schema, sql, withStaff, type Tx } from "@nutrilens/db";
import { previewText, productLabel } from "@/lib/admin-text";
import { parseProductInput } from "@/lib/product-form";
import { proposeVersion } from "./catalogue-admin";
import { config } from "./config";
import { getDb } from "./db";
import { notify } from "./notifications";
import { audit } from "./ops";
import { productNames } from "./product-names";
import type { Session } from "./session";
import { storage } from "./storage";
import { submitterRecord } from "./submissions";

/**
 * Review queue (A1). Staff only; every query runs under withStaff, so Postgres itself checks
 * the reviewer role. Items are claimed for 30 minutes (S4) so two reviewers don't collide.
 * Approving a submission creates a product proposed as verified, which then needs a
 * *second* reviewer (four-eyes, A2) on the product page. Submitters can never approve their own (S2).
 */

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isStaff = (s: Session) => s.role === "reviewer" || s.role === "admin";
type Fail = { ok: false; error: string };

export interface QueueItem {
  type: "submission" | "report";
  id: string;
  title: string;
  /** Reports: the product reported, by name ("Coco Pops (Kellogg's)"), and its id. */
  product?: { id: string; label: string; exists: boolean };
  detail: string;
  priority: number;
  createdAt: Date;
  claimedBy: string | null;
  claimedByMe: boolean;
  urgent: boolean;
}

export async function reviewQueue(session: Session): Promise<QueueItem[]> {
  if (!isStaff(session)) return [];
  const db = await getDb();
  const now = new Date();
  const [subs, reps] = await withStaff(db, session.userId, async (tx) => [
    await tx.select().from(schema.submissions).where(eq(schema.submissions.status, "submitted")).orderBy(asc(schema.submissions.updatedAt)).limit(200),
    await tx.select().from(schema.reports).where(eq(schema.reports.status, "open")).orderBy(asc(schema.reports.createdAt)).limit(200),
  ] as const);
  const items: QueueItem[] = [];
  const records = new Map<string, Awaited<ReturnType<typeof submitterRecord>>>();
  for (const s of subs) {
    if (!records.has(s.userId)) records.set(s.userId, await submitterRecord(s.userId));
    const r = records.get(s.userId)!;
    const decided = r.approved + r.rejected;
    // Reputation sets queue priority (S1): proven submitters first, then by age.
    const rate = decided >= 3 ? r.approved / decided : 0.5;
    const claimed = s.claimedBy && s.claimedUntil && s.claimedUntil > now ? s.claimedBy : null;
    items.push({
      type: "submission",
      id: s.id,
      title: s.fields.name || "Unnamed product",
      detail: `${s.fields.brand ?? ""}${s.barcode ? ` · ${s.barcode}` : ""} · ${s.flags.length} flag${s.flags.length === 1 ? "" : "s"}${s.duplicateCandidates.length ? " · possible duplicate" : ""}`,
      priority: 1 + rate,
      createdAt: s.updatedAt,
      claimedBy: claimed,
      claimedByMe: claimed === session.userId,
      urgent: false,
    });
  }
  const names = await productNames(reps.map((r) => r.productId));
  for (const r of reps) {
    const claimed = r.claimedBy && r.claimedUntil && r.claimedUntil > now ? r.claimedBy : null;
    const urgent = r.kind === "allergen_missing";
    items.push({
      type: "report",
      id: r.id,
      title: REPORT_LABEL[r.kind],
      // The product by name, the id as secondary text (audit 2026-11-28, item 4); the note cut
      // at a word with "…" (item 5).
      product: { id: r.productId, label: productLabel(r.productId, names.get(r.productId)), exists: names.has(r.productId) },
      detail: r.note ? `“${previewText(r.note, 80)}”` : "No note",
      // Allergen reports are safety issues: always first.
      priority: urgent ? 10 : 1.2,
      createdAt: r.createdAt,
      claimedBy: claimed,
      claimedByMe: claimed === session.userId,
      urgent,
    });
  }
  return items.sort((a, b) => b.priority - a.priority || a.createdAt.getTime() - b.createdAt.getTime());
}

export const REPORT_LABEL = {
  label_differs: "Label differs",
  wrong_nutrition: "Wrong nutrition",
  allergen_missing: "Allergen missing",
  other: "Other problem",
} as const;

// ---------------------------------------------------------------- claim / lock (S4)

type Kind = "submission" | "report";
const table = (k: Kind) => (k === "submission" ? schema.submissions : schema.reports);

export async function claim(session: Session, kind: Kind, id: string): Promise<{ ok: true } | Fail> {
  if (!isStaff(session) || !ID.test(id)) return { ok: false, error: "Not found." };
  const db = await getDb();
  const t = table(kind);
  const until = new Date(Date.now() + config.submissions.claimMinutes * 60_000);
  const rows = await withStaff(db, session.userId, (tx) =>
    tx
      .update(t)
      .set({ claimedBy: session.userId, claimedUntil: until })
      .where(and(eq(t.id, id), or(isNull(t.claimedBy), eq(t.claimedBy, session.userId), lt(t.claimedUntil, new Date()))))
      .returning({ id: t.id }),
  );
  if (!rows.length) return { ok: false, error: "Another reviewer is working on this. Try again later." };
  await audit(`${kind}.claimed`, { actorId: session.userId, target: `${kind}:${id}` });
  return { ok: true };
}

export async function release(session: Session, kind: Kind, id: string) {
  if (!isStaff(session) || !ID.test(id)) return;
  const db = await getDb();
  const t = table(kind);
  await withStaff(db, session.userId, (tx) =>
    tx.update(t).set({ claimedBy: null, claimedUntil: null }).where(and(eq(t.id, id), eq(t.claimedBy, session.userId))),
  );
  await audit(`${kind}.released`, { actorId: session.userId, target: `${kind}:${id}` });
}

async function holdsClaim(tx: Tx, kind: Kind, id: string, staffId: string): Promise<boolean> {
  const t = table(kind);
  const [r] = await tx.select({ by: t.claimedBy, until: t.claimedUntil }).from(t).where(eq(t.id, id)).limit(1);
  return !!r && r.by === staffId && !!r.until && r.until > new Date();
}

// ---------------------------------------------------------------- submissions

export async function getSubmissionForReview(session: Session, id: string) {
  if (!isStaff(session) || !ID.test(id)) return null;
  const db = await getDb();
  const data = await withStaff(db, session.userId, async (tx) => {
    const [s] = await tx.select().from(schema.submissions).where(eq(schema.submissions.id, id)).limit(1);
    if (!s) return null;
    const ph = await tx.select().from(schema.photos).where(eq(schema.photos.submissionId, id)).orderBy(asc(schema.photos.slot));
    return { submission: s, photos: ph };
  });
  if (!data) return null;
  const [u] = await db.select({ email: schema.users.email, phone: schema.users.phone, suspended: schema.users.submittingSuspendedAt }).from(schema.users).where(eq(schema.users.id, data.submission.userId)).limit(1);
  const record = await submitterRecord(data.submission.userId);
  return { ...data, submitter: { id: data.submission.userId, email: u?.email ?? null, phone: u?.phone ?? null, suspended: !!u?.suspended, ...record } };
}

/** Tells the submitter (in-app inbox, plus an email copy unless they turned it off). */
async function tellSubmitter(userId: string, submissionId: string, status: string, revision: number, title: string, body: string) {
  await notify(userId, {
    kind: "submission_decision",
    title,
    body,
    href: `/submissions/${submissionId}`,
    dedupeKey: `submission:${submissionId}:${status}:${revision}`,
  });
}

type Decided = { ok: true; productId?: string } | Fail;

async function decide(
  session: Session,
  id: string,
  revision: number,
  set: Partial<typeof schema.submissions.$inferInsert>,
): Promise<{ ok: true; userId: string } | Fail> {
  const db = await getDb();
  return withStaff(db, session.userId, async (tx) => {
    const [s] = await tx.select().from(schema.submissions).where(eq(schema.submissions.id, id)).limit(1);
    if (!s || s.status !== "submitted") return { ok: false as const, error: "This submission isn't waiting for review any more." };
    if (s.userId === session.userId) return { ok: false as const, error: "You can't review your own submission." };
    if (!(await holdsClaim(tx, "submission", id, session.userId))) return { ok: false as const, error: "Claim this item first (or your claim ran out)." };
    if (s.revision !== revision) return { ok: false as const, error: "The submitter changed this while you were reviewing. Reload it." };
    // Status and revision again in the write: a withdrawal or edit between the read above and
    // here must not be overwritten.
    const done = await tx
      .update(schema.submissions)
      .set({ ...set, decidedBy: session.userId, decidedAt: new Date(), claimedBy: null, claimedUntil: null, updatedAt: new Date() })
      .where(and(eq(schema.submissions.id, id), eq(schema.submissions.status, "submitted"), eq(schema.submissions.revision, revision)))
      .returning({ id: schema.submissions.id });
    if (!done.length) return { ok: false as const, error: "This submission changed while you were reviewing. Reload it." };
    return { ok: true as const, userId: s.userId };
  });
}

/**
 * Approve: the (corrected) fields become a new product, proposed as verified. A second
 * reviewer must approve it on the product page before it's public (A2).
 */
export async function approveSubmission(session: Session, id: string, revision: number, fields: Record<string, string>, message: string): Promise<Decided> {
  if (!isStaff(session) || !ID.test(id)) return { ok: false, error: "Not found." };
  const sub = await getSubmissionForReview(session, id);
  if (!sub) return { ok: false, error: "Not found." };
  if (sub.submission.userId === session.userId) return { ok: false, error: "You can't review your own submission." };
  // Checked again inside decide(); checked here first so a stale page doesn't leave a pending product behind.
  if (sub.submission.status !== "submitted") return { ok: false, error: "This submission isn't waiting for review any more." };
  if (sub.submission.revision !== revision) return { ok: false, error: "The submitter changed this while you were reviewing. Reload it." };
  const parsed = parseProductInput({ ...fields, barcode: sub.submission.barcode ?? "", verify: "yes" });
  if (!parsed.ok) return { ok: false, error: parsed.errors.join(" ") };
  // Check the claim before creating anything.
  const db = await getDb();
  const holds = await withStaff(db, session.userId, (tx) => holdsClaim(tx, "submission", id, session.userId));
  if (!holds) return { ok: false, error: "Claim this item first (or your claim ran out)." };
  const proposed = await proposeVersion(session, parsed.value, { source: "submission" });
  if (!proposed.ok) return { ok: false, error: proposed.errors.join(" ") };
  const r = await decide(session, id, revision, { status: "approved", productId: proposed.productId, fields, reviewerMessage: message.slice(0, 500) || null });
  if (!r.ok) {
    // The product was created but the submission changed under us: leave the pending version for the second reviewer to reject.
    return r;
  }
  await audit("submission.approved", { actorId: session.userId, target: `submission:${id}`, metadata: { productId: proposed.productId } });
  await tellSubmitter(r.userId, id, "approved", revision, "Thanks: your product was approved", "A NutriLens reviewer approved the product you sent. It appears in the app once a second reviewer has checked it.");
  return { ok: true, productId: proposed.productId };
}

export async function markDuplicate(session: Session, id: string, revision: number, productId: string): Promise<Decided> {
  if (!isStaff(session) || !ID.test(id) || !/^[a-zA-Z0-9-]{2,80}$/.test(productId)) return { ok: false, error: "Not found." };
  const db = await getDb();
  const [p] = await db.select({ id: schema.products.id }).from(schema.products).where(eq(schema.products.id, productId)).limit(1);
  if (!p) return { ok: false, error: "That product doesn't exist." };
  const r = await decide(session, id, revision, { status: "duplicate", productId, reviewerMessage: "We already had this product, so we kept the existing entry." });
  if (!r.ok) return r;
  await audit("submission.duplicate", { actorId: session.userId, target: `submission:${id}`, metadata: { productId } });
  await tellSubmitter(r.userId, id, "duplicate", revision, "Thanks: we already had that product", "The product you sent is already in NutriLens. Thank you for helping.");
  return { ok: true, productId };
}

export async function requestFix(session: Session, id: string, revision: number, message: string): Promise<Decided> {
  if (!isStaff(session) || !ID.test(id)) return { ok: false, error: "Not found." };
  const msg = message.trim().slice(0, 500);
  if (msg.length < 5) return { ok: false, error: "Tell the submitter what to fix." };
  const r = await decide(session, id, revision, { status: "needs_fix", reviewerMessage: msg });
  if (!r.ok) return r;
  await audit("submission.fix_requested", { actorId: session.userId, target: `submission:${id}` });
  await tellSubmitter(r.userId, id, "needs_fix", revision, "Please check your NutriLens submission", `A reviewer asked for a change: ${msg}`);
  return { ok: true };
}

export async function rejectSubmission(session: Session, id: string, revision: number, reason: string): Promise<Decided> {
  if (!isStaff(session) || !ID.test(id)) return { ok: false, error: "Not found." };
  const msg = reason.trim().slice(0, 500);
  if (msg.length < 5) return { ok: false, error: "Give a reason (the submitter sees it)." };
  const r = await decide(session, id, revision, { status: "rejected", reviewerMessage: msg });
  if (!r.ok) return r;
  await audit("submission.rejected", { actorId: session.userId, target: `submission:${id}` });
  await tellSubmitter(r.userId, id, "rejected", revision, "About your NutriLens submission", `We couldn't add the product you sent: ${msg}`);
  return { ok: true };
}

/** Moderation (S3): a reviewer removes an inappropriate photo; the file is deleted at once. */
export async function removePhoto(session: Session, photoId: string): Promise<boolean> {
  if (!isStaff(session) || !ID.test(photoId)) return false;
  const db = await getDb();
  const [p] = await withStaff(db, session.userId, (tx) =>
    tx.update(schema.photos).set({ moderation: "removed" }).where(eq(schema.photos.id, photoId)).returning({ key: schema.photos.storageKey }),
  );
  if (!p) return false;
  await storage().delete(p.key).catch(() => {});
  await audit("photo.removed", { actorId: session.userId, target: `photo:${photoId}` });
  return true;
}

/** Admin: stop (or allow again) an account submitting products (S1). */
export async function setSubmittingSuspended(session: Session, userId: string, suspended: boolean): Promise<boolean> {
  if (session.role !== "admin" || !ID.test(userId) || userId === session.userId) return false;
  const db = await getDb();
  await db.update(schema.users).set({ submittingSuspendedAt: suspended ? new Date() : null }).where(eq(schema.users.id, userId));
  await audit(suspended ? "user.submitting_suspended" : "user.submitting_restored", { actorId: session.userId, target: `user:${userId}` });
  return true;
}

// ---------------------------------------------------------------- reports

export async function getReportForReview(session: Session, id: string) {
  if (!isStaff(session) || !ID.test(id)) return null;
  const db = await getDb();
  return withStaff(db, session.userId, async (tx) => {
    const [r] = await tx.select().from(schema.reports).where(eq(schema.reports.id, id)).limit(1);
    if (!r) return null;
    const ph = await tx.select().from(schema.photos).where(eq(schema.photos.reportId, id));
    return { report: r, photos: ph };
  });
}

export async function resolveReport(session: Session, id: string, outcome: "resolved" | "dismissed", note: string): Promise<{ ok: true } | Fail> {
  if (!isStaff(session) || !ID.test(id)) return { ok: false, error: "Not found." };
  const text = note.trim().slice(0, 500);
  if (text.length < 3) return { ok: false, error: "Say what you did (or why it's dismissed)." };
  const db = await getDb();
  const r = await withStaff(db, session.userId, async (tx) => {
    const [rep] = await tx.select().from(schema.reports).where(eq(schema.reports.id, id)).limit(1);
    if (!rep || rep.status !== "open") return { ok: false as const, error: "This report is already closed." };
    if (rep.userId === session.userId) return { ok: false as const, error: "You can't close your own report." };
    if (!(await holdsClaim(tx, "report", id, session.userId))) return { ok: false as const, error: "Claim this item first (or your claim ran out)." };
    await tx
      .update(schema.reports)
      .set({ status: outcome, resolution: text, decidedBy: session.userId, decidedAt: new Date(), claimedBy: null, claimedUntil: null })
      .where(eq(schema.reports.id, id));
    return { ok: true as const, userId: rep.userId, productId: rep.productId };
  });
  if (!r.ok) return r;
  await audit(`report.${outcome}`, { actorId: session.userId, target: `report:${id}` });
  // The reporter hears back. Deliberately generic: the report itself may say why it mattered to them.
  await notify(r.userId, {
    kind: "report_resolved",
    title: outcome === "resolved" ? "Thanks: we fixed the problem you reported" : "Thanks: we checked the problem you reported",
    body:
      outcome === "resolved"
        ? "A NutriLens reviewer checked your report and updated the product."
        : "A NutriLens reviewer checked your report and found the product details already match the pack.",
    href: `/p/${encodeURIComponent(r.productId)}`,
    dedupeKey: `report:${id}`,
  });
  return { ok: true };
}

// ---------------------------------------------------------------- audit log (A7, S6)

export async function auditEntries(opts: { action?: string; target?: string; before?: number; limit?: number }) {
  const db = await getDb();
  const where = and(
    // Prefix match. Escape LIKE wildcards rather than dropping them: action names contain "_".
    opts.action ? sql`${schema.auditLog.action} LIKE ${`${opts.action.replace(/[%_\\]/g, "\\$&")}%`} ESCAPE '\\'` : undefined,
    opts.target ? eq(schema.auditLog.target, opts.target) : undefined,
    opts.before ? lt(schema.auditLog.id, opts.before) : undefined,
  );
  return db
    .select({ e: schema.auditLog, email: schema.users.email })
    .from(schema.auditLog)
    .leftJoin(schema.users, eq(schema.users.id, schema.auditLog.actorId))
    .where(where)
    .orderBy(desc(schema.auditLog.id))
    .limit(opts.limit ?? 100);
}

