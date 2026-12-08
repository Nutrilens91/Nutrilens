import type { NextRequest } from "next/server";
import { recordOptionEvent } from "@/server/dal";
import { crossSite, json, readJson } from "@/server/http";
import { getSession } from "@/server/session";

/**
 * Recommendation events sent by the page (docs/recommender.md): only "compared" so far, when a
 * person opens "Compare the two" on an option they were shown.
 *
 * POST JSON { impressionId: uuid, candidateId: string, event: "compared" } → 204, always: whether
 * or not anything was stored. Nothing is stored without the person's "Use my activity to improve
 * recommendations" opt-in, or when the impression isn't their own, and the answer doesn't say which.
 * Errors: 400 invalid, 401, 403 (cross-site), 413, 415.
 *
 * "shown" is written by the server when a result is stored, "tapped" by the result page, and
 * "saved" and "eaten" by the save and log actions. None of them can be sent here.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRODUCT_ID = /^[a-zA-Z0-9-]{2,80}$/;

export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const body = await readJson(request, 512);
  if (body instanceof Response) return body;
  const session = await getSession();
  if (!session) return json({ error: "unauthenticated" }, 401);
  const o = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  if (o.event !== "compared" || typeof o.impressionId !== "string" || !UUID.test(o.impressionId) || typeof o.candidateId !== "string" || !PRODUCT_ID.test(o.candidateId))
    return json({ error: "invalid" }, 400);
  await recordOptionEvent(session, "compared", o.candidateId, o.impressionId);
  return new Response(null, { status: 204 });
}
