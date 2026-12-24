import type { NextRequest } from "next/server";
import { askAbout, askOn, parseQuestion, parseTurns } from "@/server/ask";
import { config } from "@/server/config";
import { myAiConsent } from "@/server/dal";
import { crossSite, json, readJson } from "@/server/http";
import { audit, rateLimit } from "@/server/ops";
import { askContext, parseAskTarget } from "@/server/result-advice";
import { getSession } from "@/server/session";

/**
 * "Ask about this product" (ask.ts): one follow-up question about one result.
 *
 * JSON: { scan: uuid } or { product: id }, for?: uuid (one of the account's people),
 *       question: string, earlier?: [{ question, answer }]
 *   → 200 { kind: "answer", text, basedOn } | { kind: "medical", title, text } |
 *         { kind: "off_topic" | "unavailable", text }
 *   Errors: 400 invalid, 401, 403 onboarding | no_consent, 404 not_found, 429 limit, 503 off.
 *
 * Only for someone who ticked "Write advice for me with AI": the question goes to the AI provider
 * with their profile. Nothing is stored; the audit line is a counter with no question in it.
 */
export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const body = await readJson(request, 8192);
  if (body instanceof Response) return body;
  const session = await getSession();
  if (!session) return json({ error: "unauthenticated" }, 401);
  if (!session.onboarded) return json({ error: "onboarding" }, 403);
  if (!askOn()) return json({ error: "off" }, 503);
  const o = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const target = parseAskTarget(o);
  const question = parseQuestion(o.question);
  if (!target || !question) return json({ error: "invalid" }, 400);
  if (!(await myAiConsent(session))) return json({ error: "no_consent" }, 403);
  if (!(await rateLimit(`ask:${session.userId}`, config.asksPerDay, 86_400))) return json({ error: "limit" }, 429);
  const ctx = await askContext(session, target);
  if (!ctx) return json({ error: "not_found" }, 404);
  const answer = await askAbout(ctx.input, question, parseTurns(o.earlier));
  await audit("ask.answered", { actorId: session.userId, metadata: { kind: answer.kind } });
  return json(answer);
}
