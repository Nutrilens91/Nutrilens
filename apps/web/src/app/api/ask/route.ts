import type { NextRequest } from "next/server";
import { askAbout, askOn, packQuestion, parsePack, parseQuestion, parseTurns } from "@/server/ask";
import { config } from "@/server/config";
import { myAiConsent } from "@/server/dal";
import { crossSite, json, readJson } from "@/server/http";
import { audit, rateLimit } from "@/server/ops";
import { askContext, parseAskTarget } from "@/server/result-advice";
import { getSession } from "@/server/session";

/**
 * "Ask about this product" (ask.ts): one follow-up question about one result.
 *
 * JSON: { scan: uuid } or { product: id } or { unlisted: true, what?: string } (a pack NutriLens
 *       has no record of), for?: uuid (one of the account's people), question?: string,
 *       pack?: string (what the shopper read off the pack; a question is optional with it),
 *       earlier?: [{ question, answer }]
 *   → 200 { kind: "answer", text, basedOn, pack?: { found, checkedFor } } | { kind: "medical", title, text } |
 *         { kind: "off_topic" | "unavailable", text }
 *   Errors: 400 invalid, 401, 403 onboarding | no_consent, 404 not_found, 429 limit, 503 off.
 *
 * Only for someone who ticked "Write advice for me with AI": the question goes to the AI provider
 * with their profile. Nothing is stored; the audit line is a counter with no question in it.
 * `pack.found` is the rules engine's own check of what was typed, not the model's.
 *
 * With the adviser switched off (2026-12-29) only `pack` is taken: the rules check it and the
 * answer is fixed words. Nothing goes to an AI provider, so the AI consent isn't asked for; a
 * request without a pack reading gets 503 off.
 */
export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const body = await readJson(request, 16_384);
  if (body instanceof Response) return body;
  const session = await getSession();
  if (!session) return json({ error: "unauthenticated" }, 401);
  if (!session.onboarded) return json({ error: "onboarding" }, 403);
  const ai = askOn();
  const o =body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const target = parseAskTarget(o);
  // Something typed in the pack box that can't be used is refused, never silently dropped.
  const pack = parsePack(o.pack);
  if (o.pack !== undefined && o.pack !== null && o.pack !== "" && !pack) return json({ error: "invalid" }, 400);
  // With the adviser off there is nobody to answer a question: only a pack reading is checked.
  const typed = ai ? parseQuestion(o.question) : null;
  if (!ai && target && !pack) return json({ error: "off" }, 503);
  if (!target || (!typed && !pack)) return json({ error: "invalid" }, 400);
  // The consent is for sending a profile to the AI provider. The rules' own check sends nothing.
  if (ai && !(await myAiConsent(session))) return json({ error: "no_consent" }, 403);
  if (!(await rateLimit(`ask:${session.userId}`, config.asksPerDay, 86_400))) return json({ error: "limit" }, 429);
  const ctx = await askContext(session, target, { pack });
  if (!ctx) return json({ error: "not_found" }, 404);
  const answer = await askAbout(ctx.input, typed ?? packQuestion(ctx.who), parseTurns(o.earlier));
  await audit("ask.answered", { actorId: session.userId, metadata: { kind: answer.kind, pack: !!pack, unlisted: ctx.unlisted, ai } });
  return json(answer);
}
