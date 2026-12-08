/**
 * Foodinfo API client (https://hellofoodinfo.com, Foodinfo Enterprise Ltd, Lagos).
 * No "server-only" import: scripts/ops/import-foodinfo.ts uses it too.
 *
 * Licence: Foodinfo's terms forbid scraping or bulk-downloading the database and reselling raw
 * data without a commercial licence. So this client:
 * - only uses the official API, with your API key and encryption key;
 * - stays OFF until FOODINFO_LICENSED=1 is set, which records that your Foodinfo plan or
 *   licence allows storing the data and showing it to NutriLens users (ask
 *   legal@contact.hellofoodinfo.com and keep their written answer);
 * - keeps to a monthly budget of product lookups and requests (the free tier is 100 lookups
 *   and 1,000 requests a month), counted in the database across all processes;
 * - fetches one product at a time (never "list everything").
 *
 * Plans (hellofoodinfo.com/pricing and /docs/errors, read 2026-11-29): Free 15 requests a
 * minute; Explorer 50/min, 2,500/month; Organization 100/min, 10,000/month. Going over the
 * per-minute limit gives 429 with Retry-After; that is "busy", not the monthly "budget".
 */
import { and, eq, schema, sql, type Db } from "@nutrilens/db";
import { decryptFoodinfo } from "./foodinfo-crypto";
import { foodinfoItems, foodinfoListedBarcodes, mapFoodinfoProduct, type FoodinfoImport } from "./foodinfo-map";
import { storeExternalProduct } from "./external-import";

export interface FoodinfoSettings {
  enabled: boolean;
  /** Why it is off, for the admin page and the script. */
  reason: string;
  baseUrl: string;
  apiKey: string;
  encryptionKey: string;
  /** Also ask Foodinfo when a shopper scans a barcode we don't have (before Open Food Facts). */
  lookup: boolean;
  monthlyLookups: number;
  monthlyRequests: number;
  /** Your plan's requests per minute; the import script paces itself to this. */
  perMinute: number;
  /** One page of 100 products a day is added or brought up to date (foodinfo-sync.ts). FOODINFO_DAILY_SYNC=0 turns it off. */
  dailySync: boolean;
  /**
   * FOODINFO_MADE_IN, for example "Nigeria": the page sync only ADDS products Foodinfo says were made
   * there. Products already in the catalogue are kept up to date as before. Unset: everything is added.
   */
  madeIn?: string;
}

export function foodinfoSettings(env: Readonly<Record<string, string | undefined>> = process.env): FoodinfoSettings {
  const apiKey = (env.FOODINFO_API_KEY ?? "").trim();
  const encryptionKey = (env.FOODINFO_ENCRYPTION_KEY ?? "").trim();
  const licensed = env.FOODINFO_LICENSED === "1";
  const reason = !apiKey || !encryptionKey
    ? "Set FOODINFO_API_KEY and FOODINFO_ENCRYPTION_KEY (Foodinfo dashboard › Settings › Security)."
    : !licensed
      ? "Set FOODINFO_LICENSED=1 once Foodinfo has confirmed your plan allows storing and showing its data in NutriLens."
      : "";
  const int = (v: string | undefined, d: number) => (v && /^\d+$/.test(v) ? Number(v) : d);
  return {
    enabled: !reason,
    reason,
    baseUrl: (env.FOODINFO_BASE_URL ?? "https://api.hellofoodinfo.com/v1").replace(/\/$/, ""),
    apiKey,
    encryptionKey,
    lookup: env.FOODINFO_LOOKUP === "1",
    monthlyLookups: int(env.FOODINFO_MONTHLY_LOOKUPS, 100),
    monthlyRequests: int(env.FOODINFO_MONTHLY_REQUESTS, 1000),
    perMinute: Math.max(1, int(env.FOODINFO_PER_MINUTE, 15)),
    dailySync: env.FOODINFO_DAILY_SYNC !== "0",
    madeIn: (env.FOODINFO_MADE_IN ?? "").trim().slice(0, 60),
  };
}

/** "busy": over the per-minute limit (429), try again in a minute. "budget": this month's is spent. */
export type FoodinfoError = "disabled" | "budget" | "busy" | "absent" | "error";

/**
 * The decrypted payload may itself be `{ success, data }` (docs › Errors › Troubleshooting):
 * returns what's inside, or "absent" when it says success: false.
 */
export function unwrapFoodinfo(value: unknown): unknown | "absent" {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const o = value as { success?: unknown; data?: unknown };
  if (o.success === false) return "absent";
  return "success" in o && "data" in o ? (o.data ?? "absent") : value;
}

function monthStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** Takes one unit of this month's budget; false when it's used up. Shared across processes. */
async function spend(db: Db, kind: "lookups" | "requests", limit: number): Promise<boolean> {
  const windowStart = monthStart();
  const key = `foodinfo:${kind}`;
  const [row] = await db
    .insert(schema.rateLimits)
    .values({ key, windowStart, count: 1 })
    .onConflictDoUpdate({
      target: schema.rateLimits.key,
      set: {
        count: sql`CASE WHEN ${schema.rateLimits.windowStart} = ${windowStart} THEN ${schema.rateLimits.count} + 1 ELSE 1 END`,
        windowStart,
      },
    })
    .returning({ count: schema.rateLimits.count });
  return (row?.count ?? Infinity) <= limit;
}

/** What's left this month, for the script and the admin page. */
export async function foodinfoBudget(db: Db, s = foodinfoSettings()): Promise<{ lookups: number; requests: number }> {
  const windowStart = monthStart();
  const used = async (kind: string) => {
    const [r] = await db
      .select({ count: schema.rateLimits.count })
      .from(schema.rateLimits)
      .where(and(eq(schema.rateLimits.key, `foodinfo:${kind}`), eq(schema.rateLimits.windowStart, windowStart)))
      .limit(1);
    return r?.count ?? 0;
  };
  return { lookups: Math.max(0, s.monthlyLookups - (await used("lookups"))), requests: Math.max(0, s.monthlyRequests - (await used("requests"))) };
}

/** One GET: 8 s timeout, decrypts the envelope, fails closed. */
async function get(db: Db, s: FoodinfoSettings, path: string, lookup: boolean): Promise<unknown | FoodinfoError> {
  if (!s.enabled) return "disabled";
  if (!(await spend(db, "requests", s.monthlyRequests))) return "budget";
  if (lookup && !(await spend(db, "lookups", s.monthlyLookups))) return "budget";
  try {
    const res = await fetch(`${s.baseUrl}${path}`, {
      headers: { Authorization: `Bearer ${s.apiKey}`, Accept: "application/json", "User-Agent": "NutriLens/0.1 (food assessment; Nigeria)" },
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    if (res.status === 404) return "absent";
    if (res.status === 429) return "busy";
    if (!res.ok) return "error";
    const text = await res.text();
    if (text.length > 4_000_000) return "error";
    const body = JSON.parse(text) as { success?: boolean; data?: unknown };
    if (body.success === false) return "absent";
    // Encrypted endpoints send `{ encrypted: true, data: "<base64 envelope>" }`; anything else is used as it is.
    return unwrapFoodinfo(typeof body.data === "string" ? decryptFoodinfo(body.data, s.encryptionKey) : (body.data ?? body));
  } catch {
    return "error";
  }
}

/**
 * One raw GET, decrypted and unwrapped but not mapped: for `import-foodinfo --probe`, to check
 * the live reply shapes against the docs. Spends one request (and a lookup when `lookup`).
 */
export function foodinfoRaw(db: Db, path: string, lookup = false, s = foodinfoSettings()): Promise<unknown | FoodinfoError> {
  return get(db, s, path, lookup);
}

/**
 * Full product (label, nutrition, NAFDAC, NOVA) by barcode. Counts as one lookup. `askAs` is the
 * form Foodinfo files the barcode under when that isn't our normalised one (a 12-digit UPC, or
 * 14 digits with a leading 0): it only answers to that exact form.
 */
export async function fetchFoodinfoProduct(db: Db, gtin: string, s = foodinfoSettings(), askAs = gtin): Promise<FoodinfoImport | FoodinfoError> {
  if (!/^\d{8,14}$/.test(gtin) || !/^\d{8,14}$/.test(askAs)) return "absent";
  const r = await get(db, s, `/products/${askAs}`, true);
  if (typeof r === "string") return r as FoodinfoError;
  const imp = mapFoodinfoProduct(r);
  // A different product than the one asked for is not an answer.
  return imp && imp.gtin === gtin ? imp : "absent";
}

export type FoodinfoFilter = "search" | "brand" | "manufacturer" | "category" | "country";

/** Barcodes from one page of a search or filter (max 100 per page). Counts as a request, not a lookup. */
export async function listFoodinfoBarcodes(
  db: Db,
  filter: FoodinfoFilter,
  value: string,
  page = 1,
  s = foodinfoSettings(),
): Promise<string[] | FoodinfoError> {
  const r = await listFoodinfoListedBarcodes(db, filter, value, page, s);
  return typeof r === "string" ? r : r.map((o) => o.gtin);
}

/** As listFoodinfoBarcodes, with the form Foodinfo files each barcode under (see fetchFoodinfoProduct). */
export async function listFoodinfoListedBarcodes(
  db: Db,
  filter: FoodinfoFilter,
  value: string,
  page = 1,
  s = foodinfoSettings(),
): Promise<{ gtin: string; listed: string }[] | FoodinfoError> {
  const q = encodeURIComponent(value.slice(0, 100));
  const path =
    filter === "search" ? `/products/search?query=${q}&page=${page}&limit=100` : `/products/filter/${filter}?${filter}=${q}&page=${page}&limit=100`;
  const r = await get(db, s, path, false);
  if (typeof r === "string") return r as FoodinfoError;
  return foodinfoListedBarcodes(r);
}

/** How many products one page of the daily sync holds (the API's most per page). */
export const FOODINFO_PAGE_SIZE = 100;

/**
 * One page of Foodinfo's product list, each item with its full label data (as GET
 * /products/:barcode gives it). One request, no lookups. Used by the daily sync
 * (foodinfo-sync.ts), one page a day: never "everything at once".
 */
export async function listFoodinfoPage(db: Db, page: number, s = foodinfoSettings()): Promise<unknown[] | FoodinfoError> {
  const r = await get(db, s, `/products?page=${Math.max(1, Math.floor(page))}&limit=${FOODINFO_PAGE_SIZE}`, false);
  if (typeof r === "string") return r as FoodinfoError;
  return foodinfoItems(r);
}

export type FoodinfoImportResult = { result: "added" | "exists"; productId: string } | { result: FoodinfoError };

/** Imports one barcode unless the catalogue already has it (then nothing is spent). */
export async function importFoodinfoBarcode(db: Db, gtin: string, s = foodinfoSettings(), askAs = gtin): Promise<FoodinfoImportResult> {
  const [own] = await db.select({ id: schema.products.id }).from(schema.products).where(eq(schema.products.barcode, gtin)).limit(1);
  if (own) return { result: "exists", productId: own.id };
  const imp = await fetchFoodinfoProduct(db, gtin, s, askAs);
  if (typeof imp === "string") return { result: imp };
  await storeExternalProduct(db, imp, "foodinfo");
  const [row] = await db.select({ id: schema.products.id }).from(schema.products).where(eq(schema.products.barcode, gtin)).limit(1);
  return row ? { result: "added", productId: row.id } : { result: "error" };
}
