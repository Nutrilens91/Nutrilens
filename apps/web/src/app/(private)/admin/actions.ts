"use server";

import { redirect } from "next/navigation";
import type { FieldsState } from "@/components/label-fields-form";
import {
  approveSubmission,
  claim as claimItem,
  markDuplicate,
  release as releaseItem,
  rejectSubmission,
  removePhoto as removePhotoById,
  requestFix,
  resolveReport,
  setSubmittingSuspended,
} from "@/server/review";
import { discardDraft, publishRules, saveDraft } from "@/server/rules-store";
import { parseRulesForm } from "@/lib/rules-form";
import { csvRecords } from "@/lib/csv-parse";
import { parseProductInput } from "@/lib/product-form";
import {
  adminGetProduct,
  approveVersion,
  createCategory,
  dismissRecheck,
  mergeProducts,
  proposeVersion,
  rejectProduct,
  rejectVersion,
  restoreRemoved,
  verifyAsIs,
} from "@/server/catalogue-admin";
import { readAndStore, reviewReading } from "@/server/label-readings";
import { saveJudgment } from "@/server/rec-judgments";
import { requireStaff } from "@/server/session";

/**
 * Catalogue editor actions (A2/A3). Server Actions check Origin against Host (CSRF, W8);
 * each one re-checks the staff role and fresh two-step verification.
 */

export interface EditorState {
  errors: string[];
  values: Record<string, string>;
  attempt: number;
}

function strings(form: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of form.entries()) if (typeof v === "string") out[k] = v.slice(0, 5000);
  return out;
}

export async function saveProduct(prev: EditorState, form: FormData): Promise<EditorState> {
  const session = await requireStaff();
  const fields = strings(form);
  const parsed = parseProductInput(fields);
  const fail = (errors: string[]) => ({ errors, values: fields, attempt: prev.attempt + 1 });
  if (!parsed.ok) return fail(parsed.errors);
  const r = await proposeVersion(session, parsed.value, {
    productId: fields.productId || undefined,
    baseVersionId: fields.baseVersionId || null,
    selfApproveReason: fields.selfApproveReason || undefined,
  });
  if (!r.ok) return fail(r.errors);
  redirect(`/admin/products/${r.productId}?m=${r.selfApproved ? "self_approved" : r.status}`);
}

// ---------------------------------------------------------------- pending issues after Retest 4, F3 to F5

/** Approve from the pending changes page (F4); your own change needs a reason (F1). */
export async function approvePending(versionId: string, _prev: SimpleState, form: FormData): Promise<SimpleState> {
  const session = await requireStaff();
  const r = await approveVersion(session, versionId, String(form.get("note") ?? ""));
  if (!r.ok) return { error: r.error };
  redirect("/admin/pending?m=approved");
}

export async function rejectPending(versionId: string, _prev: SimpleState, form: FormData): Promise<SimpleState> {
  const session = await requireStaff();
  const r = await rejectVersion(session, versionId, String(form.get("reason") ?? ""));
  if (!r.ok) return { error: r.error };
  redirect("/admin/pending?m=rejected");
}

/** Verify from the queue (F3): the record as it is, marked as checked against the pack. */
export async function verifyFromQueue(productId: string, back: string, _prev: SimpleState, form: FormData): Promise<SimpleState> {
  const session = await requireStaff();
  const r = await verifyAsIs(session, productId, String(form.get("selfApproveReason") ?? ""));
  if (!r.ok) return { error: r.errors.join("\n") };
  redirect(`${safeBack(back)}${safeBack(back).includes("?") ? "&" : "?"}m=${r.selfApproved ? "verified" : r.status === "live" ? "verified" : "pending"}`);
}

/** Reject from the queue (F3): out of the catalogue, with a reason (restorable on Removed products). */
export async function rejectFromQueue(productId: string, back: string, _prev: SimpleState, form: FormData): Promise<SimpleState> {
  const session = await requireStaff();
  const r = await rejectProduct(session, productId, String(form.get("reason") ?? ""));
  if (!r.ok) return { error: r.error };
  redirect(`${safeBack(back)}${safeBack(back).includes("?") ? "&" : "?"}m=removed`);
}

/** Dismiss a re-verification flag from the queue: the record is right, the source wasn't. */
export async function dismissRecheckFromQueue(productId: string, back: string, _prev: SimpleState, form: FormData): Promise<SimpleState> {
  const session = await requireStaff();
  const r = await dismissRecheck(session, productId, String(form.get("note") ?? ""));
  if (!r.ok) return { error: r.error };
  redirect(`${safeBack(back)}${safeBack(back).includes("?") ? "&" : "?"}m=dismissed`);
}

/** Restore a removed product (F5). */
export async function restoreProductAction(productId: string): Promise<SimpleState> {
  const session = await requireStaff();
  const r = await restoreRemoved(session, [productId]);
  if (!r.ok) return { error: r.error };
  redirect(`/admin/products/${productId}?m=restored`);
}

/** Only our own admin pages. */
function safeBack(back: string): string {
  return /^\/admin\/[a-z/]*(\?[a-zA-Z0-9=&%._+-]*)?$/.test(back) ? back.replace(/[?&]m=[a-z_]+/, "") : "/admin/verify";
}

export interface SimpleState {
  error: string;
  message?: string;
}

export async function approve(versionId: string, _prev: SimpleState, form: FormData): Promise<SimpleState> {
  const session = await requireStaff();
  const r = await approveVersion(session, versionId, String(form.get("note") ?? ""));
  if (!r.ok) return { error: r.error };
  redirect(`/admin/products/${r.productId}?m=approved`);
}

export async function reject(versionId: string, _prev: SimpleState, form: FormData): Promise<SimpleState> {
  const session = await requireStaff();
  const r = await rejectVersion(session, versionId, String(form.get("reason") ?? ""));
  if (!r.ok) return { error: r.error };
  redirect(`/admin/products/${r.productId}?m=rejected`);
}

export async function merge(fromId: string, _prev: SimpleState, form: FormData): Promise<SimpleState> {
  const session = await requireStaff();
  const r = await mergeProducts(session, fromId, String(form.get("into") ?? "").trim());
  if (!r.ok) return { error: r.error };
  redirect(`/admin/products/${r.productId}?m=merged`);
}

export async function addCategory(_prev: SimpleState, form: FormData): Promise<SimpleState> {
  const session = await requireStaff();
  const r = await createCategory(session, { id: String(form.get("id") ?? ""), name: String(form.get("name") ?? ""), kind: String(form.get("kind") ?? "") });
  if (!r.ok) return { error: r.error ?? "Couldn't add the category." };
  redirect("/admin/categories?m=added");
}

const CSV_COLUMNS: Record<string, string> = {
  barcode: "barcode",
  name: "name",
  brand: "brand",
  category: "categoryId",
  kind: "kind",
  pack_size: "packSize",
  ingredients: "ingredientsText",
  may_contain: "mayContain",
  basis: "basis",
  serving_size: "servingSize",
  energy_kcal: "energyKcal",
  energy_kj: "energyKj",
  fat: "fat",
  saturates: "saturates",
  sugars: "sugars",
  salt: "salt",
  sodium: "sodium",
  carbs: "carbs",
  protein: "protein",
  fibre: "fibre",
};

/**
 * Seeding sprint import: each row becomes a NEW product proposed as verified, so every one
 * waits for a second reviewer (A2). Existing barcodes are skipped, never overwritten.
 */
export async function importCsv(_prev: SimpleState, form: FormData): Promise<SimpleState> {
  const session = await requireStaff();
  const file = form.get("file");
  const text = file instanceof File && file.size ? (file.size > 900_000 ? "" : await file.text()) : String(form.get("csv") ?? "");
  if (!text.trim()) return { error: "Choose a CSV file (up to 900 KB, about 2,000 rows) or paste CSV text." };
  const { header, records } = csvRecords(text, 500);
  const missing = ["name", "brand", "category", "kind", "basis"].filter((c) => !header.includes(c));
  if (missing.length) return { error: `Missing columns: ${missing.join(", ")}.` };
  let created = 0;
  const problems: string[] = [];
  for (const [i, rec] of records.entries()) {
    const fields: Record<string, string> = { verify: "yes" };
    for (const [col, key] of Object.entries(CSV_COLUMNS)) if (rec[col] !== undefined) fields[key] = rec[col]!;
    const parsed = parseProductInput(fields);
    const line = i + 2;
    if (!parsed.ok) {
      problems.push(`Line ${line}: ${parsed.errors.join(" ")}`);
      continue;
    }
    const r = await proposeVersion(session, parsed.value, { source: "import" });
    if (r.ok) created++;
    else problems.push(`Line ${line}: ${r.errors.join(" ")}`);
  }
  return {
    error: problems.length ? `${problems.length} row(s) not imported:\n${problems.slice(0, 50).join("\n")}` : "",
    message: `${created} product(s) added and waiting for a second reviewer.`,
  };
}

// ---------------------------------------------------------------- review queue (Phase 5)

const back = (kind: "submission" | "report", id: string, m?: string) => `/admin/queue/${kind}s/${id}${m ? `?m=${m}` : ""}`;

export async function claimAction(kind: "submission" | "report", id: string): Promise<SimpleState> {
  const session = await requireStaff();
  const r = await claimItem(session, kind, id);
  if (!r.ok) return { error: r.error };
  redirect(back(kind, id, "claimed"));
}

export async function releaseAction(kind: "submission" | "report", id: string): Promise<void> {
  const session = await requireStaff();
  await releaseItem(session, kind, id);
  redirect("/admin/queue");
}

export async function approveSubmissionAction(id: string, revision: number, prev: FieldsState, form: FormData): Promise<FieldsState> {
  const session = await requireStaff();
  const fields = strings(form);
  const r = await approveSubmission(session, id, revision, fields, fields.message ?? "");
  if (!r.ok) return { errors: [r.error], values: fields, attempt: prev.attempt + 1 };
  redirect(`/admin/products/${r.productId}?m=pending`);
}

export async function fixAction(id: string, revision: number, _prev: SimpleState, form: FormData): Promise<SimpleState> {
  const session = await requireStaff();
  const r = await requestFix(session, id, revision, String(form.get("message") ?? ""));
  if (!r.ok) return { error: r.error };
  redirect("/admin/queue?m=fix_requested");
}

export async function rejectSubmissionAction(id: string, revision: number, _prev: SimpleState, form: FormData): Promise<SimpleState> {
  const session = await requireStaff();
  const r = await rejectSubmission(session, id, revision, String(form.get("reason") ?? ""));
  if (!r.ok) return { error: r.error };
  redirect("/admin/queue?m=rejected");
}

export async function duplicateAction(id: string, revision: number, _prev: SimpleState, form: FormData): Promise<SimpleState> {
  const session = await requireStaff();
  const r = await markDuplicate(session, id, revision, String(form.get("productId") ?? "").trim());
  if (!r.ok) return { error: r.error };
  redirect("/admin/queue?m=duplicate");
}

export async function removePhotoAction(photoId: string, returnTo: string): Promise<void> {
  const session = await requireStaff();
  await removePhotoById(session, photoId);
  redirect(returnTo.startsWith("/admin/") ? returnTo : "/admin/queue");
}

export async function suspendAction(userId: string, suspended: boolean, returnTo: string): Promise<void> {
  const session = await requireStaff();
  await setSubmittingSuspended(session, userId, suspended);
  redirect(returnTo.startsWith("/admin/") ? returnTo : "/admin/queue");
}

export async function resolveReportAction(id: string, outcome: "resolved" | "dismissed", _prev: SimpleState, form: FormData): Promise<SimpleState> {
  const session = await requireStaff();
  const r = await resolveReport(session, id, outcome, String(form.get("note") ?? ""));
  if (!r.ok) return { error: r.error };
  redirect(`/admin/queue?m=${outcome}`);
}

// ---------------------------------------------------------------- rules editor (A4)

export async function saveRulesDraft(draftId: string | null, prev: FieldsState, form: FormData): Promise<FieldsState> {
  const session = await requireStaff();
  const fields = strings(form);
  const parsed = parseRulesForm(fields);
  const r = await saveDraft(session, parsed, fields.notes ?? "", draftId ?? undefined);
  if (!r.ok) return { errors: r.errors, values: fields, attempt: prev.attempt + 1 };
  redirect(`/admin/rules/${r.id}?m=saved`);
}

export async function publishRulesAction(draftId: string): Promise<SimpleState> {
  const session = await requireStaff();
  const r = await publishRules(session, draftId);
  if (!r.ok) return { error: r.error };
  redirect(`/admin/rules/${draftId}?m=published`);
}

export async function discardRulesAction(draftId: string): Promise<SimpleState> {
  const session = await requireStaff();
  await discardDraft(session, draftId);
  redirect("/admin/rules?m=discarded");
}

/** Label readings (label-readings.ts): read a list NutriLens can't read, then confirm or reject it. */
export async function readLabelNow(productId: string): Promise<SimpleState> {
  await requireStaff();
  const data = await adminGetProduct(productId);
  if (!data?.live) return { error: "This product has no live version." };
  const r = await readAndStore({ name: data.live.name, ingredientsText: data.live.ingredientsText, mayContain: data.live.mayContain });
  if (!r) return { error: "The label couldn't be read. Try again, or edit the product and type the list in English." };
  redirect(`/admin/products/${productId}?m=read`);
}

export async function confirmReading(productId: string, _prev: SimpleState, form: FormData): Promise<SimpleState> {
  const session = await requireStaff();
  const r = await reviewReading(session, productId, "confirm", {
    ingredientsEn: String(form.get("ingredientsEn") ?? ""),
    mayContainEn: String(form.get("mayContainEn") ?? ""),
  });
  if (!r.ok) return { error: r.error };
  redirect(`/admin/products/${productId}?m=reading_confirmed`);
}

export async function rejectReading(productId: string): Promise<SimpleState> {
  const session = await requireStaff();
  const r = await reviewReading(session, productId, "reject", { ingredientsEn: "", mayContainEn: "" });
  if (!r.ok) return { error: r.error };
  redirect(`/admin/products/${productId}?m=reading_rejected`);
}

/**
 * Judgments page: one grade for one candidate (docs/recommender.md). The data layer refuses a
 * candidate the rules engine doesn't allow for that product and profile.
 */
export async function gradeCandidate(profileKey: string, productId: string, candidateId: string, form: FormData): Promise<void> {
  const session = await requireStaff();
  const grade = Number(form.get("grade"));
  const r = Number.isInteger(grade) ? await saveJudgment(session, { profileKey, productId, candidateId, grade }) : "invalid";
  redirect(`/admin/judgments?profile=${encodeURIComponent(profileKey)}${r === "invalid" ? "&m=invalid" : ""}`);
}
