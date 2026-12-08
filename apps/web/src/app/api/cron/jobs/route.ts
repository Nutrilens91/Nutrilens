import { createHash, timingSafeEqual } from "node:crypto";
import { config } from "@/server/config";
import { runDue } from "@/server/jobs";
import { logError } from "@/server/redact";
// Registers the job handlers (daily clean-up, re-checks, Foodinfo sync, label reading).
import "@/server/worker";

/**
 * Runs the background jobs once: for hosts with no long-lived process (Vercel), where the job
 * loop in instrumentation.ts only lives as long as a request does. A scheduler calls this with
 * `Authorization: Bearer <CRON_SECRET>` (Vercel Cron does so by itself when CRON_SECRET is set;
 * see vercel.json). Jobs are claimed with row locks, so two calls at once never run a job twice.
 *
 * Without CRON_SECRET the route does not exist (404). It reads no session and returns counts only.
 */
export const maxDuration = 300;

function sameSecret(given: string, expected: string): boolean {
  // Hashed first so the comparison takes the same time whatever the lengths are.
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export async function GET(request: Request) {
  if (config.cronSecret.length < 16) return new Response("Not found", { status: 404 });
  const auth = request.headers.get("authorization") ?? "";
  if (!auth.startsWith("Bearer ") || !sameSecret(auth.slice(7), config.cronSecret)) return new Response("Unauthorized", { status: 401 });
  try {
    const ran = await runDue();
    return Response.json({ ok: true, ran }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    logError("cron jobs failed", e);
    return Response.json({ ok: false }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
