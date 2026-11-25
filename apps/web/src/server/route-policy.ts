/**
 * Which paths are public (no session, may be cached later) vs private (personal data,
 * never shared-cached). Pure, unit-tested, used by the proxy. Loopholes W1/W2.
 */

const PUBLIC_EXACT = new Set(["/", "/browse", "/compare", "/rules", "/privacy", "/terms", "/disclosure", "/manifest.webmanifest", "/robots.txt", "/sitemap.xml"]);
/** Auth pages are "public" (no personal data in them) but are still rendered dynamically. */
const PUBLIC_PREFIX = ["/p/", "/browse/", "/rules/", "/vendor/", "/about", "/help", "/legal/", "/sign-in", "/sign-up", "/check-email", "/verify-email", "/forgot-password", "/reset-password"];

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
