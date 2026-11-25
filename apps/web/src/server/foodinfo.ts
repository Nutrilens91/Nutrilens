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
 */
import { and, eq, schema, sql, type Db } from "@nutrilens/db";
import { decryptFoodinfo } from "./foodinfo-crypto";
import { foodinfoBarcodes, mapFoodinfoProduct, type FoodinfoImport } from "./foodinfo-map";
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
  };
}

export type FoodinfoError = "disabled" | "budget" | "absent" | "error";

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
    if (res.status === 429) return "budget";
    if (!res.ok) return "error";
    const text = await res.text();
    if (text.length > 4_000_000) return "error";
    const body = JSON.parse(text) as { success?: boolean; data?: unknown };
    if (body.success === false) return "absent";
    // Encrypted endpoints send a base64 envelope; anything else is used as it is.
    return typeof body.data === "string" ? decryptFoodinfo(body.data, s.encryptionKey) : (body.data ?? body);
  } catch {
    return "error";
  }
}

/** Full product (label, nutrition, NAFDAC, NOVA) by barcode. Counts as one lookup. */
export async function fetchFoodinfoProduct(db: Db, gtin: string, s = foodinfoSettings()): Promise<FoodinfoImport | FoodinfoError> {
  if (!/^\d{8,14}$/.test(gtin)) return "absent";
  const r = await get(db, s, `/products/${gtin}`, true);
  if (typeof r === "string") return r as FoodinfoError;
  return mapFoodinfoProduct(r) ?? "absent";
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
  const q = encodeURIComponent(value.slice(0, 100));
  const path =
    filter === "search" ? `/products/search?query=${q}&page=${page}&limit=100` : `/products/filter/${filter}?${filter}=${q}&page=${page}&limit=100`;
  const r = await get(db, s, path, false);
  if (typeof r === "string") return r as FoodinfoError;
  return foodinfoBarcodes(r);
}

export type FoodinfoImportResult = { result: "added" | "exists"; productId: string } | { result: FoodinfoError };

/** Imports one barcode unless the catalogue already has it (then nothing is spent). */
export async function importFoodinfoBarcode(db: Db, gtin: string, s = foodinfoSettings()): Promise<FoodinfoImportResult> {
  const [own] = await db.select({ id: schema.products.id }).from(schema.products).where(eq(schema.products.barcode, gtin)).limit(1);
  if (own) return { result: "exists", productId: own.id };
  const imp = await fetchFoodinfoProduct(db, gtin, s);
  if (typeof imp === "string") return { result: imp };
  await storeExternalProduct(db, imp, "foodinfo");
  const [row] = await db.select({ id: schema.products.id }).from(schema.products).where(eq(schema.products.barcode, gtin)).limit(1);
  return row ? { result: "added", productId: row.id } : { result: "error" };
}
