import type { NextRequest } from "next/server";
import { crossSite, json, readJson } from "@/server/http";
import { getSession } from "@/server/session";
import { parseNeeds } from "@/server/validate";
import { readAvoidWords } from "@/server/word-interpreter";

/**
 * What the health-needs editor's "anything else to avoid" words mean: which are understood,
 * which look misspelt, which belong in a tick box. Suggestions only; nothing is saved here.
 * JSON only: a cross-site HTML form cannot send it.
 */
export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const session = await getSession();
  if (!session) return json({ error: "unauthenticated" }, 401);
  // The same rules as saving them: at most 20 words of letters, spaces, hyphens and apostrophes.
  const words = parseNeeds({ conditions: [], sensitivities: [], customAvoid: (body as { words?: unknown } | null)?.words ?? [] })?.customAvoid;
  if (!words) return json({ error: "invalid" }, 400);
  return json({ readings: await readAvoidWords(session.userId, words) });
}
