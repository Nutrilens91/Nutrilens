import type { NextRequest } from "next/server";
import { saveMyNeeds } from "@/server/dal";
import { crossSite, json, readJson } from "@/server/http";
import { getSession } from "@/server/session";

/** Autosave from the health-needs editor. JSON only: a cross-site HTML form cannot send it. */
export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const session = await getSession();
  if (!session) return json({ error: "unauthenticated" }, 401);
  // `personId`: one of the people the account shops for; left out for the account holder.
  const personId = body && typeof body === "object" && typeof (body as { personId?: unknown }).personId === "string" ? (body as { personId: string }).personId : null;
  const r = await saveMyNeeds(session, body, personId);
  if (r === "saved") return json({ ok: true });
  return json({ error: r }, r === "no_consent" ? 403 : 400);
}
