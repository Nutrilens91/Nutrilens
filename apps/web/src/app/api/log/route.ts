import type { NextRequest } from "next/server";
import { createLog, getMyPeople, parseLogForm, parseLogJson } from "@/server/dal";
import { crossSite, formFields, json, readJson, seeOther } from "@/server/http";
import { getSession } from "@/server/session";

/**
 * Add a consumption-log entry (F13) for one scan (B2: the scan id travels with the action).
 *
 * JSON (sent by sendLog() in lib/log-queue.ts, online or replayed from the offline queue):
 *   { clientId: uuid, scanId: uuid, quantity: number (g or ml), eatenAt?: ISO string, personId?: uuid }
 *   → 201 { id } when stored, 200 { id } when that clientId was already stored (idempotent).
 *   Errors: 400 invalid, 401, 403 onboarding, 404 not_found (scan), 415, 429.
 *
 * Plain form (no JavaScript): clientId, scanId, packs, eatenAt (datetime-local, WAT) → 303
 * back to the scan. The page renders a fresh clientId, so a double submit is stored once.
 *
 * Estimates are always computed on the server from the scan's product; the client sends none.
 */
export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const isJson = (request.headers.get("content-type") ?? "").startsWith("application/json");

  let input: ReturnType<typeof parseLogJson>;
  let back = "/history";
  if (isJson) {
    const body = await readJson(request, 1024);
    if (body instanceof Response) return body;
    input = parseLogJson(body);
  } else {
    const fields = await formFields(request);
    if (/^[0-9a-f-]{36}$/i.test(fields.scanId ?? "")) back = `/scans/${fields.scanId!.toLowerCase()}`;
    input = parseLogForm(fields);
  }

  const session = await getSession();
  if (!session) return isJson ? json({ error: "unauthenticated" }, 401) : seeOther("/sign-in");
  if (!session.onboarded) return isJson ? json({ error: "onboarding" }, 403) : seeOther("/onboarding");
  if (!input) return isJson ? json({ error: "invalid" }, 400) : seeOther(`${back}?e=log_invalid#log`);

  // Logged for one of the people the account shops for: only an id that is really theirs.
  if (input.personId && !(await getMyPeople(session)).some((p) => p.id === input.personId)) return isJson ? json({ error: "invalid" }, 400) : seeOther(`${back}?e=log_invalid#log`);

  const r = await createLog(session, input);
  if (r === "not_found") return isJson ? json({ error: "not_found" }, 404) : seeOther("/history");
  if (r === "rate_limited") return isJson ? json({ error: "rate_limited" }, 429) : seeOther(`${back}?e=rate_limited#log`);
  return isJson ? json({ id: r.id }, r.created ? 201 : 200) : seeOther(`/scans/${input.scanId}?m=logged${input.personId ? `&for=${input.personId}` : ""}#log`);
}
