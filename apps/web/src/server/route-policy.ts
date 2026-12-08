/**
 * Which paths are public (no session, may be cached later) vs private (personal data,
 * never shared-cached). Pure, unit-tested, used by the proxy. Loopholes W1/W2.
 */

const PUBLIC_EXACT = new Set(["/", "/browse", "/compare", "/rules", "/privacy", "/terms", "/disclosure", "/manifest.webmanifest", "/robots.txt", "/sitemap.xml"]);
/** Auth pages are "public" (no personal data in them) but are still rendered dynamically. */
const PUBLIC_PREFIX = ["/p/", "/browse/", "/rules/", "/vendor/", "/about", "/help", "/legal/", "/sign-in", "/sign-up", "/check-email", "/verify-email", "/forgot-password", "/reset-password"];

/**
 * Request header the proxy sets to the path and query asked for, so server code can send a
 * signed-out visitor to /sign-in?next=… (admin audit 2026-11-28). Set by the proxy on every
 * request, overwriting anything a client sent; still validated (safeNext) before use.
 */
export const PATH_HEADER = "x-nl-path";

export function isPublicPath(pathname: string): boolean {
  if (PUBLIC_EXACT.has(pathname)) return true;
  return PUBLIC_PREFIX.some((p) => pathname.startsWith(p));
}

/** Everything not explicitly public is private: fail closed. */
export function cacheControlFor(pathname: string): string | null {
  return isPublicPath(pathname) ? null : "private, no-store, max-age=0";
}

/**
 * CSRF defence for route handlers that change state (W8). Server Actions already compare
 * Origin and Host; plain route handlers call this.
 */
export function isSameOrigin(originHeader: string | null, hostHeader: string | null): boolean {
  if (!originHeader || !hostHeader) return false;
  try {
    return new URL(originHeader).host === hostHeader;
  } catch {
    return false;
  }
}
