import { NextResponse, type NextRequest } from "next/server";
import { FOODINFO_IMAGE_ORIGIN } from "./lib/foodinfo-image";
import { SCOPE_COOKIE, SCOPE_HEADER } from "./lib/sw-policy";
import { buildCsp, makeNonce } from "./server/csp";
import { cacheControlFor, PATH_HEADER } from "./server/route-policy";

/**
 * Runs before every page and API request.
 * - Per-request CSP nonce (W7). Next.js reads the nonce from the request's CSP header and
 *   applies it to its own scripts.
 * - Fail-closed caching (W1): every non-public path gets `private, no-store`.
 * - Offline cache scope (W6, docs/decisions/0003-offline-cache.md): on personal responses, a
 *   one-way hash of the session cookie, as a readable cookie and a response header. The service
 *   worker files saved results under it and deletes them when it changes or disappears.
 */

const SESSION_COOKIES = ["__Host-nl_session", "nl_session"];
const SCOPE_MAX_AGE = 60 * 60 * 24 * 30;

async function scopeFor(sessionToken: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`nl-offline-scope\u0000${sessionToken}`));
  let s = "";
  for (const b of new Uint8Array(digest).slice(0, 18)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function uploadOrigin(v: string | undefined): string[] {
  if (!v) return [];
  try {
    const u = new URL(v);
    return u.protocol === "https:" && u.origin === v.replace(/\/$/, "") ? [u.origin] : [];
  } catch {
    return [];
  }
}

export async function proxy(request: NextRequest) {
  const nonce = makeNonce();
  const csp = buildCsp({
    nonce,
    isDev: process.env.NODE_ENV === "development",
    turnstile: !!process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY,
    // Direct-to-storage photo uploads (server/uploads.ts): the bucket's origin, and only that.
    connectOrigins: uploadOrigin(process.env.S3_UPLOAD_ORIGIN),
    // Pack pictures of products imported from Foodinfo (foodinfo-map.ts keeps only this host).
    imgOrigins: [FOODINFO_IMAGE_ORIGIN],
  });

  // Signed in (a session cookie), the guest search and scan pages send you to your own (fix plan
  // P4-03). "?guest=1" is the way back when the cookie turns out to be stale.
  const path0 = request.nextUrl.pathname;
  const hasSession = SESSION_COOKIES.some((n) => !!request.cookies.get(n)?.value);
  if (hasSession && (path0 === "/browse" || path0 === "/browse/scan") && !request.nextUrl.searchParams.has("guest")) {
    const to = request.nextUrl.clone();
    to.pathname = path0 === "/browse" ? "/search" : "/scan";
    // /browse/scan?barcode=… is a lookup: the signed-in scan route takes it from the same query.
    return NextResponse.redirect(to, 307);
  }

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  // The page asked for, so a sign-in or two-step check can send you back to it (?next=, admin
  // audit 2026-11-28). Always set here, so a client can't supply it; validated where it is used.
  requestHeaders.set(PATH_HEADER, `${path0}${request.nextUrl.search}`);
  requestHeaders.set("Content-Security-Policy", csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);

  const path = request.nextUrl.pathname;
  const cc = cacheControlFor(path);
  if (cc) response.headers.set("Cache-Control", cc);

  // Offline cache scope. Only on personal (never shared-cached) responses, never on public
  // pages (W2: identical for everyone). Sign-in/out routes manage the cookie themselves.
  const session = SESSION_COOKIES.map((n) => request.cookies.get(n)?.value).find(Boolean);
  const current = request.cookies.get(SCOPE_COOKIE)?.value;
  if (!session) {
    if (current) response.cookies.delete(SCOPE_COOKIE);
  } else if (cc && !path.startsWith("/api/auth/")) {
    const scope = await scopeFor(session);
    response.headers.set(SCOPE_HEADER, scope);
    if (current !== scope) {
      response.cookies.set(SCOPE_COOKIE, scope, {
        path: "/",
        sameSite: "strict",
        // Read by our own scripts (log queue, service worker hand-off); it identifies nothing by itself.
        httpOnly: false,
        secure: request.nextUrl.protocol === "https:" || (process.env.NODE_ENV === "production" && process.env.NUTRILENS_INSECURE_COOKIE !== "1"),
        maxAge: SCOPE_MAX_AGE,
      });
    }
  }

  return response;
}

export const config = {
  matcher: [
    {
      // sw.js gets its own headers in next.config.ts (no page CSP, no-cache).
      source: "/((?!_next/static|_next/image|favicon.ico|icons/|sw.js).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
