import { NextResponse, type NextRequest } from "next/server";
import { countClick, offerTarget } from "@/server/offers";
import { clientIp, rateLimit } from "@/server/ops";

/**
 * Outbound partner link (F11, C4). Follows ONLY the URL stored for this offer: nothing in the
 * request can change where it goes, so it can't be used as an open redirect. Unknown,
 * inactive or stale offers are a 404. Clicks are counted per offer per day, without any user
 * id or IP; link-preview bots and rapid repeats aren't counted.
 */

const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|telegram|slack|discord|headless|curl|wget|python|httpclient/i;

function notFound() {
  return new NextResponse("Not found", { status: 404, headers: { "Cache-Control": "private, no-store", "Content-Type": "text/plain; charset=utf-8" } });
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ offerId: string }> }) {
  const { offerId } = await params;
  const target = await offerTarget(offerId);
  if (!target) return notFound();

  // The rate-limit key is temporary (a fixed window) and never stored with the click.
  // Without a trusted proxy every visitor shares one key ("direct"), so per-IP limits would
  // throttle everyone: then only the bot filter applies.
  const ip = await clientIp();
  const knownIp = ip !== "direct" && ip !== "unknown";
  if (knownIp && !(await rateLimit(`go:${ip}`, 120, 3600))) {
    return new NextResponse("Too many requests", { status: 429, headers: { "Cache-Control": "private, no-store", "Retry-After": "600" } });
  }
  const ua = request.headers.get("user-agent") ?? "";
  const prefetch = request.headers.get("next-router-prefetch") || request.headers.get("purpose") === "prefetch" || request.headers.get("sec-purpose")?.includes("prefetch");
  const human = !!ua && !BOT.test(ua) && !prefetch;
  if (human && (!knownIp || (await rateLimit(`go:${ip}:${offerId}`, 5, 3600)))) await countClick(offerId);

  return new NextResponse(null, {
    status: 302,
    headers: { Location: target, "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" },
  });
}
