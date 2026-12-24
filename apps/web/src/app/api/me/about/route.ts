import type { NextRequest } from "next/server";
import { saveMyAbout } from "@/server/dal";
import { crossSite, json, readJson } from "@/server/http";
import { getSession } from "@/server/session";

/**
 * Autosave from "About you" (age, sex, height, weight, goal, activity): { about, personId? }.
 * `personId`: one of the people the account shops for; left out for the account holder.
 * JSON only: a cross-site HTML form cannot send it.
 */
export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const session = await getSession();
  if (!session) return json({ error: "unauthenticated" }, 401);
  const o = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const personId = typeof o.personId === "string" ? o.personId : null;
  const r = await saveMyAbout(session, o.about, personId);
  if (r === "saved") return json({ ok: true });
  return json({ error: r }, r === "no_consent" ? 403 : 400);
}
