import type { NextRequest } from "next/server";
import { parseBarcode } from "@nutrilens/rules";
import { track } from "@/server/analytics";
import { lookupBarcode, recordInvalidBarcode } from "@/server/catalogue";
import { createScan } from "@/server/dal";
import { crossSite, formFields, json, readJson, seeOther, withQuery } from "@/server/http";
import { clientIp, rateLimit } from "@/server/ops";
import { getSession } from "@/server/session";

/**
 * Scans become real actions (Phase 3/4): scan, photo, typed barcode, search pick and
 * re-check each create a scan with a stored result snapshot. Viewing a page never does.
 *
 * Accepts JSON (scanner; answers with { url }) or a plain form post (works without
 * JavaScript; answers with a 303 redirect). Signed out: the barcode is still looked up and
 * the person is sent to the public product page with the general rating.
 */

const METHODS = new Set(["scan", "photo", "manual", "search", "recheck"] as const);
type Method = typeof METHODS extends Set<infer T> ? T : never;

export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;

  const isJson = (request.headers.get("content-type") ?? "").startsWith("application/json");
  let input: Record<string, unknown>;
  if (isJson) {
    const body = await readJson(request, 2048);
    if (body instanceof Response) return body;
    input = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } else input = await formFields(request);

  const reply = (url: string, status = 200) => (isJson ? json({ url }, status) : seeOther(url));
  const fail = (error: string, status: number, url: string) => (isJson ? json({ error }, status) : seeOther(url));

  const method = (METHODS.has(input.method as Method) ? input.method : "manual") as Method;
  const session = await getSession();
  // Counters only (docs/analytics.md): no user, IP, product or barcode is attached.
  track(`scan.method.${method}`);

  if (!(await rateLimit(`lookup:${await clientIp()}`, 120, 60))) {
    track("scan.rate_limited");
    return fail("rate_limited", 429, "/scan?e=rate");
  }

  let productId = typeof input.productId === "string" ? input.productId : "";
  if (typeof input.barcode === "string" && input.barcode) {
    // The box takes a barcode or a name (scanner.tsx); without JavaScript a name arrives here.
    if (/\p{L}/u.test(input.barcode)) return reply(withQuery(session ? "/search" : "/browse", { q: input.barcode.trim().slice(0, 80) }));
    const parsed = parseBarcode(input.barcode);
    if (!parsed.ok) {
      track("scan.lookup.invalid");
      await recordInvalidBarcode();
      return fail("invalid_barcode", 422, withQuery(session ? "/scan" : "/browse/scan", { e: parsed.problem }));
    }
    const found = await lookupBarcode(parsed.gtin);
    track(found ? `scan.lookup.${found.outcome}` : "scan.lookup.miss");
    if (!found) return fail("not_found", 404, withQuery(session ? "/scan" : "/browse/scan", { missing: parsed.gtin }));
    productId = found.product.id;
  }
  if (!/^[a-zA-Z0-9-]{2,80}$/.test(productId)) return fail("invalid", 400, "/browse");

  if (!session) {
    track("scan.guest_redirect");
    return reply(`/p/${productId}`);
  }
  if (!session.onboarded) {
    track("scan.onboarding_redirect");
    return reply("/onboarding");
  }

  const r = await createScan(session, productId, method);
  if (r === "not_found") return fail("not_found", 404, "/search");
  if (r === "rate_limited") {
    track("scan.rate_limited");
    return fail("rate_limited", 429, "/scan?e=rate");
  }
  track("scan.created");
  // "Log what I ate" on a live result: open the new scan with its log panel open. One fixed
  // value, never a URL, so this can't redirect anywhere else.
  // `for`: one of the people the account shops for. Only an id, and the result page checks it
  // is theirs; anything else shows the account holder's result.
  const who = typeof input.for === "string" && /^[0-9a-f-]{36}$/i.test(input.for) ? input.for.toLowerCase() : "";
  if (input.then === "log") return reply(`/scans/${r.scanId}?log=open${who ? `&for=${who}` : ""}#log`);
  return reply(`/scans/${r.scanId}${who ? `?for=${who}` : ""}`);
}
