"use server";

import { redirect } from "next/navigation";
import type { FieldsState } from "@/components/label-fields-form";
import { requireOnboarded } from "@/server/session";
import { confirmSubmission } from "@/server/submissions";

function strings(form: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of form.entries()) if (typeof v === "string") out[k] = v.slice(0, 5000);
  return out;
}

/** The submitter checked the fields: send to the review queue (or back after a fix). */
export async function confirm(id: string, revision: number, prev: FieldsState, form: FormData): Promise<FieldsState> {
  const session = await requireOnboarded();
  const fields = strings(form);
  const r = await confirmSubmission(session, id, fields, revision);
  if (!r.ok) return { errors: r.errors, values: fields, attempt: prev.attempt + 1 };
  redirect(`/submissions/${id}?m=sent`);
}
