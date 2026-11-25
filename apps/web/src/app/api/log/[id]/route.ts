import type { NextRequest, NextResponse } from "next/server";
import { deleteLog, parseLogUpdate, updateLog } from "@/server/dal";
import { crossSite, formFields, json, readJson, seeOther } from "@/server/http";
import { getSession, type Session } from "@/server/session";

/**
 * Edit or delete one consumption-log entry (F13). Someone else's entry id gives the same 404
 * as one that doesn't exist (row-level security).
 *
 * PATCH (JSON) { quantity?: number (g or ml), eatenAt?: ISO string } → 200 { id }
 * DELETE → 200 { id }
 * POST (plain form, no JavaScript) { _action: "update" | "delete", packs?, eatenAt?, next? } → 303
 */

type Ctx = { params: Promise<{ id: string }> };

/** Where a form goes back to: the scan page or Insights only (no open redirects). */
function backTo(next: string | undefined): string {
  if (next && /^\/scans\/[0-9a-f-]{36}$/i.test(next)) return next;
  return "/insights";
}

type Auth = { error: NextResponse; session?: undefined } | { error?: undefined; session: Session };

async function signedIn(isJson: boolean): Promise<Auth> {
  const session = await getSession();
  if (!session) return { error: isJson ? json({ error: "unauthenticated" }, 401) : seeOther("/sign-in") };
  if (!session.onboarded) return { error: isJson ? json({ error: "onboarding" }, 403) : seeOther("/onboarding") };
  return { session };
}

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const body = await readJson(request, 1024);
  if (body instanceof Response) return body;
  const auth = await signedIn(true);
  if (auth.error) return auth.error;
  const id = (await params).id;
  if (body && typeof body === "object" && "packs" in body) return json({ error: "invalid" }, 400);
  const update = parseLogUpdate(body);
  if (!update) return json({ error: "invalid" }, 400);
  const r = await updateLog(auth.session, id, update);
  if (r === "not_found") return json({ error: "not_found" }, 404);
  if (r === "rate_limited") return json({ error: "rate_limited" }, 429);
  return json({ id });
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const auth = await signedIn(true);
  if (auth.error) return auth.error;
  const id = (await params).id;
  if (!(await deleteLog(auth.session, id))) return json({ error: "not_found" }, 404);
  return json({ id });
}

export async function POST(request: NextRequest, { params }: Ctx) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const fields = await formFields(request);
  const auth = await signedIn(false);
  if (auth.error) return auth.error;
  const id = (await params).id;
  const back = backTo(fields.next);
  if (!/^[0-9a-f-]{36}$/i.test(id)) return seeOther(back);
  if (fields._action === "delete") {
    await deleteLog(auth.session, id);
    return seeOther(`${back}?m=log_deleted`);
  }
  if (fields._action !== "update") return seeOther(back);
  const update = parseLogUpdate({ packs: fields.packs, eatenAt: fields.eatenAt });
  if (!update) return seeOther(`/insights/entry/${encodeURIComponent(id)}?e=log_invalid`);
  const r = await updateLog(auth.session, id, update);
  if (r === "not_found") return seeOther("/insights");
  if (r === "rate_limited") return seeOther(`/insights/entry/${encodeURIComponent(id)}?e=rate_limited`);
  return seeOther(`${back}?m=log_updated`);
}
