import type { NextRequest } from "next/server";
import { mergeGuestHistory } from "@/server/dal";
import { crossSite, json, readJson } from "@/server/http";
import { getSession } from "@/server/session";

export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const session = await getSession();
  if (!session) return json({ error: "unauthenticated" }, 401);
  if (!session.onboarded) return json({ error: "onboarding" }, 403);
  return json({ merged: await mergeGuestHistory(session, body) });
}
