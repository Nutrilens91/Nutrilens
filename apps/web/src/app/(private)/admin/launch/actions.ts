"use server";

import { redirect } from "next/navigation";
import { recordSignoff } from "@/server/launch-gates";
import { requireStaff } from "@/server/session";

/**
 * Launch sign-offs (Phase 8). Server Actions compare Origin with Host (CSRF, W8); this one
 * re-checks staff role + fresh two-step verification, and recordSignoff() allows admins only.
 * Every sign-off is an append-only audit entry (`launch.signoff`).
 */
export async function recordSignoffAction(_prev: { error: string; message?: string }, form: FormData): Promise<{ error: string; message?: string }> {
  const session = await requireStaff();
  const fields: Record<string, string> = {};
  for (const [k, v] of form.entries()) if (typeof v === "string") fields[k] = v.slice(0, 2000);
  const r = await recordSignoff(session, fields);
  if (!r.ok) return { error: r.error };
  redirect("/admin/launch?m=recorded");
}
