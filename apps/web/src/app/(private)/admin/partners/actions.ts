"use server";

import { redirect } from "next/navigation";
import { importOffers, parsePartnerInput, savePartner, setOfferActive } from "@/server/offers";
import { requireStaff } from "@/server/session";

/**
 * Partner and price-import actions (A5). Admin only, with fresh two-step verification
 * (requireStaff) re-checked on every call; Server Actions also check Origin against Host (W8).
 * Every change is audited in src/server/offers.ts.
 */

export interface SimpleState {
  error: string;
  message?: string;
}

function strings(form: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of form.entries()) if (typeof v === "string") out[k] = v.slice(0, 2000);
  return out;
}

export async function createPartnerAction(_prev: SimpleState, form: FormData): Promise<SimpleState> {
  const session = await requireStaff();
  if (session.role !== "admin") return { error: "Only admins can manage partners." };
  const parsed = parsePartnerInput(strings(form));
  if (!parsed.ok) return { error: parsed.errors.join("\n") };
  const r = await savePartner(session, parsed.value, "create");
  if (!r.ok) return { error: r.error };
  redirect(`/admin/partners/${parsed.value.id}?m=created`);
}

export async function editPartnerAction(id: string, _prev: SimpleState, form: FormData): Promise<SimpleState> {
  const session = await requireStaff();
  if (session.role !== "admin") return { error: "Only admins can manage partners." };
  const parsed = parsePartnerInput({ ...strings(form), id });
  if (!parsed.ok) return { error: parsed.errors.join("\n") };
  const r = await savePartner(session, parsed.value, "edit");
  if (!r.ok) return { error: r.error };
  redirect(`/admin/partners/${id}?m=saved`);
}

export async function importOffersAction(_prev: SimpleState, form: FormData): Promise<SimpleState> {
  const session = await requireStaff();
  if (session.role !== "admin") return { error: "Only admins can import prices." };
  const file = form.get("file");
  const text = file instanceof File && file.size ? (file.size > 900_000 ? "" : await file.text()) : String(form.get("csv") ?? "");
  if (!text.trim()) return { error: "Choose a CSV file (up to 900 KB) or paste CSV text." };
  const r = await importOffers(session, text);
  if ("error" in r) return { error: r.error };
  return {
    error: r.problems.length ? `${r.problems.length} row(s) not imported:\n${r.problems.slice(0, 50).join("\n")}` : "",
    message: `${r.imported} price(s) imported.`,
  };
}

export async function setOfferActiveAction(offerId: string, active: boolean): Promise<void> {
  const session = await requireStaff();
  if (session.role !== "admin") redirect("/admin");
  await setOfferActive(session, offerId, active);
  redirect("/admin/offers?m=updated");
}
