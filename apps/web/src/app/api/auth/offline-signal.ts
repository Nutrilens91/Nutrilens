import type { NextResponse } from "next/server";
import { SCOPE_COOKIE } from "@/lib/sw-policy";

/**
 * Sign-out's server-side half of clearing offline data (docs/decisions/0003-offline-cache.md).
 * The service worker already wipes its personal caches and queued logs when it sees the
 * sign-out request; this makes the browser do it too, even if no service worker is running:
 * - `Clear-Site-Data: "cache", "storage"`: HTTP cache, back/forward cache, Cache Storage,
 *   IndexedDB, localStorage and the service worker registration for this origin (re-registered
 *   on the next page). Cookies are left alone (the session cookie is deleted separately).
 * - The offline scope cookie is deleted, so pages report "nobody signed in" to the worker.
 */
export function clearOfflineData(res: NextResponse): NextResponse {
  res.headers.set("Clear-Site-Data", '"cache", "storage"');
  res.cookies.delete(SCOPE_COOKIE);
  return res;
}
