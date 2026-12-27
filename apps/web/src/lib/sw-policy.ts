/**
 * Service-worker cache rules (Phase 7, loopholes W1 and W6). Pure functions, unit-tested.
 *
 * public/sw.js is hand-written plain JavaScript (no build step) and carries its own copy of
 * these rules; sw-policy.test.ts loads sw.js and checks that both agree on a table of cases.
 * Change both together. Design and reasoning: docs/decisions/0003-offline-cache.md.
 */

import { isPublicPath } from "@/server/route-policy";

/** Bump with every change to sw.js that should replace the shell/public caches. */
export const SW_VERSION = "p7-3";

export const CACHE = {
  shell: `nl-shell-${SW_VERSION}`,
  /** /_next/static is content-hashed and immutable, so it is kept across versions (trimmed). */
  static: "nl-static",
  public: `nl-public-${SW_VERSION}`,
  meta: "nl-meta",
  /** "2": saved results from before the fresh start of 2026-12-27 are deleted from every device. */
  userPrefix: "nl-user-2-",
} as const;

export const LIMITS = {
  userEntries: 20,
  userMaxAgeMs: 7 * 24 * 60 * 60 * 1000,
  publicEntries: 40,
  publicMaxAgeMs: 7 * 24 * 60 * 60 * 1000,
  staticEntries: 250,
  /** With a saved copy available, wait this long for the network before showing it. */
  networkTimeoutMs: 6000,
} as const;

/** The per-session cache scope, sent by the proxy as a cookie and a response header. */
export const SCOPE_COOKIE = "nl_scope";
export const SCOPE_HEADER = "x-nl-scope";
export const SCOPE_RE = /^[A-Za-z0-9_-]{16,64}$/;

export type Route =
  /** Not ours to handle: the browser does its normal thing. */
  | "bypass"
  /** A sign-in/sign-up/sign-out (any non-GET to /api/auth/*): wipe personal offline data first. */
  | "auth-mutation"
  /** Content-hashed build output and icons: cache first. */
  | "static"
  /** Public page: network first, saved public copy, then the offline page. */
  | "nav-public"
  /** A personal result (/scans/:id): network first, then the per-user cache, then the offline page. */
  | "nav-user"
  /** Anything else: network only, offline page on failure. Never stored. */
  | "nav-network";

export interface RequestInfo {
  url: string;
  method: string;
  /** Request.mode: "navigate" for page loads. */
  mode: string;
}

/** Navigations that are never stored, even though some are "public" (auth pages). */
const NEVER_STORE_PREFIX = ["/api/", "/admin", "/dev", "/sign-in", "/sign-up", "/check-email", "/verify-email", "/confirm-email", "/forgot-password", "/reset-password", "/mfa", "/onboarding", "/offline"];
/** Public pages worth keeping a copy of (a subset of route-policy's public paths). */
const PUBLIC_STORE_EXACT = ["/", "/browse", "/compare", "/privacy", "/terms", "/disclosure"];
const PUBLIC_STORE_PREFIX = ["/p/", "/browse/", "/help", "/about", "/legal/"];
const SCAN_RE = /^\/scans\/[0-9a-fA-F-]{36}$/;

function startsWithSegment(path: string, prefix: string): boolean {
  if (prefix.endsWith("/")) return path.startsWith(prefix);
  return path === prefix || path.startsWith(`${prefix}/`);
}

export function isNeverStored(pathname: string): boolean {
  return NEVER_STORE_PREFIX.some((p) => startsWithSegment(pathname, p));
}

export function isStorablePublic(pathname: string): boolean {
  if (isNeverStored(pathname) || !isPublicPath(pathname)) return false;
  return PUBLIC_STORE_EXACT.includes(pathname) || PUBLIC_STORE_PREFIX.some((p) => startsWithSegment(pathname, p));
}

export function isUserResult(pathname: string): boolean {
  return SCAN_RE.test(pathname);
}

export function classify(req: RequestInfo, origin: string): Route {
  let u: URL;
  try {
    u = new URL(req.url);
  } catch {
    return "bypass";
  }
  if (u.origin !== origin) return "bypass";
  const path = u.pathname;
  if (req.method !== "GET" && req.method !== "HEAD") return path.startsWith("/api/auth/") ? "auth-mutation" : "bypass";
  if (req.method !== "GET") return "bypass";
  if (path === "/sw.js") return "bypass";
  if (path.startsWith("/_next/static/") || path.startsWith("/icons/")) return "static";
  if (req.mode !== "navigate") return "bypass";
  if (isNeverStored(path)) return "nav-network";
  if (isUserResult(path)) return "nav-user";
  if (isStorablePublic(path)) return "nav-public";
  return "nav-network";
}

/** Cache key: personal results ignore the query string; public pages keep it (search results). */
export function cacheKey(url: string, route: Route): string {
  const u = new URL(url);
  u.hash = "";
  if (route === "nav-user") u.search = "";
  return u.toString();
}

export interface ResponseInfo {
  status: number;
  /** Response.type: only "basic" (same-origin, not opaque, not a redirect) is stored. */
  type: string;
  redirected: boolean;
  contentType: string | null;
  scope: string | null;
}

/** Whether a navigation response may be stored for `route`. */
export function isStorable(res: ResponseInfo, route: Route): boolean {
  if (res.status !== 200 || res.type !== "basic" || res.redirected) return false;
  if (!(res.contentType ?? "").startsWith("text/html")) return false;
  if (route === "nav-public") return res.scope === null; // a public page never carries a session scope
  if (route === "nav-user") return res.scope !== null && SCOPE_RE.test(res.scope);
  return false;
}

export function readScopeCookie(cookieHeader: string | null | undefined): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === SCOPE_COOKIE) {
      const v = part.slice(i + 1).trim();
      return SCOPE_RE.test(v) ? v : null;
    }
  }
  return null;
}

export function userCacheName(scope: string): string {
  return CACHE.userPrefix + scope;
}

/** Caches to delete when the service worker activates or the signed-in session changes. */
export function staleCaches(names: readonly string[], currentScope: string | null): string[] {
  const keep = new Set<string>([CACHE.shell, CACHE.static, CACHE.public, CACHE.meta]);
  if (currentScope) keep.add(userCacheName(currentScope));
  return names.filter((n) => n.startsWith("nl-") && !keep.has(n));
}

export interface Entry {
  key: string;
  storedAt: number;
}

/** Which entries to delete: everything expired, then the oldest beyond `max`. */
export function evictions(entries: readonly Entry[], now: number, max: number, maxAgeMs: number): string[] {
  const out: string[] = [];
  const live: Entry[] = [];
  for (const e of entries) {
    if (!(e.storedAt > 0) || now - e.storedAt > maxAgeMs || e.storedAt > now + 60_000) out.push(e.key);
    else live.push(e);
  }
  live.sort((a, b) => b.storedAt - a.storedAt);
  for (const e of live.slice(max)) out.push(e.key);
  return out;
}

export function isFresh(storedAt: number, now: number, maxAgeMs: number): boolean {
  return storedAt > 0 && now - storedAt <= maxAgeMs && storedAt <= now + 60_000;
}

/** Static assets an HTML page needs (scripts, styles, fonts), for precaching the offline page. */
export function assetsIn(html: string): string[] {
  const out = new Set<string>();
  const re = /(?:src|href)="(\/_next\/static\/[^"?#]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) out.add(m[1]!);
  return [...out];
}
