import "server-only";
import { normalize } from "@nutrilens/rules";
import { config } from "./config";
import { getDb } from "./db";
import { removedBarcodes } from "./removed-products";
import { mapOffSearchHits, OFF_SEARCH_FIELDS, type OffSearchHit } from "./off-map";
import { clientIp, rateLimit } from "./ops";
import { Lru } from "./result-cache";

/**
 * Name search in Open Food Facts, worldwide (no country filter), for when our catalogue has
 * few matches. Only the search words go to OFF: no user, session or IP (D5, docs/compliance/dpia.md).
 *
 * Hits are candidates, not products: nothing is imported here. Opening one runs the normal
 * barcode lookup (catalogue.ts lookupBarcode), which fetches the full record and imports it
 * as unverified. Search runs as people type, so answers are cached and calls are capped
 * per IP and app-wide; a cap or an outage shows "try again", never an error page.
 */

export type OffSearchOutcome = { hits: OffSearchHit[] } | { unavailable: "busy" | "error" };

/**
 * When OFF is asked at all: a real query, no category filter (OFF hits have none of ours), and
 * either few local matches or only typo-tolerant guesses (no product actually matched).
 */
/** Whether a product NutriLens doesn't hold may be brought in from outside on a scan or search (off with LIBRARY_ONLY). */
export function outsideLookups(): boolean {
  return config.off.auto;
}

export function offSearchWanted(q: string, categoryId: string | undefined, localCount: number, fuzzy = false): boolean {
  // A barcode isn't a name: it is looked up as a scan would be (catalogue.ts searchBarcode).
  if (/^[\d\s-]+$/.test(q.trim())) return false;
  return config.off.auto && !categoryId && (localCount < 5 || fuzzy) && normalize(q).replace(/\s/g, "").length >= 3;
}

const cache = new Lru<{ at: number; hits: OffSearchHit[] }>(500);

/** Hits minus barcodes taken out of the catalogue (clean-up of 2026-11-26): they aren't re-imported. */
export async function searchOff(q: string, exclude: string[] = []): Promise<OffSearchOutcome> {
  const out = await searchOffHits(q, exclude);
  if (!("hits" in out) || !out.hits.length) return out;
  const gone = await removedBarcodes(await getDb(), out.hits.map((h) => h.gtin));
  return gone.size ? { hits: out.hits.filter((h) => !gone.has(h.gtin)) } : out;
}

async function searchOffHits(q: string, exclude: string[]): Promise<OffSearchOutcome> {
  const term = normalize(q).slice(0, 80);
  const cached = cache.get(term);
  if (cached && Date.now() - cached.at < config.off.searchCacheSec * 1000) {
    return { hits: cached.hits.filter((h) => !exclude.includes(h.gtin)) };
  }
  if (!(await rateLimit(`off-search:${await clientIp()}`, config.off.searchPerIpPerMinute, 60))) return { unavailable: "busy" };
  if (!(await rateLimit("off-search:all", config.off.searchPerMinute, 60))) return { unavailable: "busy" };

  try {
    const url = `${config.off.searchUrl}/search?q=${encodeURIComponent(term)}&langs=en&page_size=20&fields=${OFF_SEARCH_FIELDS}`;
    const res = await fetch(url, {
      headers: { "User-Agent": "NutriLens/0.1 (packaged-food lookup; Nigeria)", Accept: "application/json" },
      signal: AbortSignal.timeout(3000),
      cache: "no-store",
    });
    if (!res.ok) return { unavailable: res.status === 429 ? "busy" : "error" };
    const text = await res.text();
    if (text.length > 500_000) return { unavailable: "error" };
    const hits = mapOffSearchHits(JSON.parse(text));
    cache.set(term, { at: Date.now(), hits });
    return { hits: hits.filter((h) => !exclude.includes(h.gtin)) };
  } catch {
    return { unavailable: "error" };
  }
}
