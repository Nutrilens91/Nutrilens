"use server";

import { redirect } from "next/navigation";
import { setSubmittingSuspended } from "@/server/review";
import { requireStaff } from "@/server/session";
import { resetUserMfa, setUserRole, signOutUserEverywhere, type ChangeResult } from "@/server/users-admin";

/**
 * Users and roles (A6). Admin only, with fresh two-step verification (requireStaff) re-checked
 * on every call; Server Actions also check Origin against Host (W8). The rules and the audit
 * entries are in src/server/users-admin.ts. On success the page reloads with ?m=<what happened>.
 */

export interface SimpleState {
  error: string;
  message?: string;
}

const ID = /^[0-9a-f-]{36}$/i;

async function admin() {
  const session = await requireStaff();
  return session.role === "admin" ? session : null;
}

function finish(userId: string, r: ChangeResult, m: string): SimpleState {
  if (!r.ok) return { error: r.error };
  redirect(`/admin/users/${ID.test(userId) ? userId : ""}?m=${m}`);
}

export async function setRoleAction(userId: string, _prev: SimpleState, form: FormData): Promise<SimpleState> {
  const session = await admin();
  if (!session) return { error: "Only admins can change roles." };
  const role = String(form.get("role") ?? "");
  return finish(userId, await setUserRole(session, userId, role, String(form.get("reason") ?? "")), role === "user" ? "demoted" : "promoted");
}

export async function resetMfaAction(userId: string, _prev: SimpleState, form: FormData): Promise<SimpleState> {
  const session = await admin();
  if (!session) return { error: "Only admins can reset two-step verification." };
  return finish(userId, await resetUserMfa(session, userId, String(form.get("reason") ?? "")), "mfa");
}

export async function signOutAction(userId: string): Promise<SimpleState> {
  const session = await admin();
  if (!session) return { error: "Only admins can do this." };
  return finish(userId, await signOutUserEverywhere(session, userId), "signed_out");
}

export async function setSuspendedAction(userId: string, suspended: boolean): Promise<SimpleState> {
  const session = await admin();
  if (!session) return { error: "Only admins can do this." };
  const ok = await setSubmittingSuspended(session, userId, suspended);
  return finish(userId, ok ? { ok: true, message: "" } : { ok: false, error: "Not changed (you can't change your own account)." }, suspended ? "suspended" : "restored");
}
