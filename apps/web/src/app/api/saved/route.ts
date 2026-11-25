import type { NextRequest } from "next/server";
import { setSaved } from "@/server/dal";
import { crossSite, formFields, json, readJson, seeOther } from "@/server/http";
import { getSession } from "@/server/session";

/**
 * Saved products (F15).
 *
 * POST JSON { productId: string, saved?: boolean (default true) } → 200 { productId, saved }
 * DELETE JSON { productId } (or ?productId=) → 200 { productId, saved: false }
 * POST plain form { productId, action: "save" | "remove", next? } → 303 back (works without JavaScript)
 * Errors: 400 invalid, 401, 403 onboarding, 404 not_found, 415, 429.
 */

const PRODUCT_ID = /^[a-zA-Z0-9-]{2,80}$/;

/** Only back to the pages that show the button (no open redirects). */
function backTo(next: string | undefined, productId: string): string {
  if (next && /^\/(scans\/[0-9a-f-]{36}|result\/[a-zA-Z0-9-]{2,80}|history(\?tab=saved)?)$/i.test(next)) return next;
  return `/result/${productId}`;
}

async function auth(isJson: boolean) {
  const session = await getSession();
  if (!session) return { fail: isJson ? json({ error: "unauthenticated" }, 401) : seeOther("/sign-in"), session: null };
  if (!session.onboarded) return { fail: isJson ? json({ error: "onboarding" }, 403) : seeOther("/onboarding"), session: null };
  return { fail: null, session };
}

export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const isJson = (request.headers.get("content-type") ?? "").startsWith("application/json");

  let productId: unknown;
  let saved = true;
  let next: string | undefined;
  if (isJson) {
    const body = await readJson(request, 512);
    if (body instanceof Response) return body;
    const o = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    productId = o.productId;
    if (o.saved !== undefined && typeof o.saved !== "boolean") return json({ error: "invalid" }, 400);
    saved = o.saved !== false;
  } else {
    const fields = await formFields(request);
    productId = fields.productId;
    saved = fields.action !== "remove";
    next = fields.next;
  }

  const { fail, session } = await auth(isJson);
  if (!session) return fail!;
  if (typeof productId !== "string" || !PRODUCT_ID.test(productId)) return isJson ? json({ error: "invalid" }, 400) : seeOther("/history?tab=saved");

  const r = await setSaved(session, productId, saved);
  if (r === "not_found") return isJson ? json({ error: "not_found" }, 404) : seeOther("/history?tab=saved");
  if (r === "rate_limited") return isJson ? json({ error: "rate_limited" }, 429) : seeOther(backTo(next, productId));
  return isJson ? json(r) : seeOther(backTo(next, productId));
}

export async function DELETE(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  let productId: unknown = request.nextUrl.searchParams.get("productId");
  if (!productId) {
    const body = await readJson(request, 512);
    if (body instanceof Response) return body;
    productId = body && typeof body === "object" ? (body as Record<string, unknown>).productId : undefined;
  }
  const { fail, session } = await auth(true);
  if (!session) return fail!;
  if (typeof productId !== "string" || !PRODUCT_ID.test(productId)) return json({ error: "invalid" }, 400);
  const r = await setSaved(session, productId, false);
  if (r === "rate_limited") return json({ error: "rate_limited" }, 429);
  if (r === "not_found") return json({ error: "not_found" }, 404);
  return json(r);
}
