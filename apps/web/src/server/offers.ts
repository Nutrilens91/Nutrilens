import "server-only";
import { and, asc, desc, eq, gte, inArray, isNull, lt, schema, sql } from "@nutrilens/db";
import { csvRecords } from "@/lib/csv-parse";
import { getDb } from "./db";
import { audit } from "./ops";
import type { Session } from "./session";

/**
 * Partner offers (F11, A5, C1–C4, D9).
 *
 * - Offers are joined AFTER ranking: nothing in results.ts / alternatives() reads these tables (C1).
 * - Partners have no catalogue access; an offer links to a product by id only (C2).
 * - A disclosure is shown before every outbound link (C3); /go/[offerId] follows only the
 *   stored URL, which must be https on the partner's own website (C4).
 * - Prices carry an "as of" date; offers older than 14 days are hidden (D9).
 * - Click counts are per offer per day: no user id, no IP.
 */

export const OFFER_MAX_AGE_DAYS = 14;
const MAX_NAIRA = 10_000_000;
const ID = /^[0-9a-f-]{36}$/i;
const PRODUCT_ID = /^[a-zA-Z0-9-]{2,80}$/;

export const COMMISSION_NOTE = "NutriLens may earn a commission. This never changes scores or which options we recommend.";

// ---------------------------------------------------------------- validation (pure)

export interface PartnerInput {
  id: string;
  name: string;
  website: string;
  disclosure: string;
  active: boolean;
}

export function parsePartnerInput(f: Record<string, string | undefined>): { ok: true; value: PartnerInput } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const id = (f.id ?? "").trim().toLowerCase();
  const name = (f.name ?? "").trim().replace(/\s+/g, " ");
  const disclosure = (f.disclosure ?? "").trim().replace(/\s+/g, " ");
  let website = "";
  if (!/^[a-z0-9-]{2,40}$/.test(id)) errors.push("Id: 2–40 lower-case letters, digits or dashes.");
  if (name.length < 2 || name.length > 80) errors.push("Name: 2–80 characters.");
  try {
    const u = new URL((f.website ?? "").trim());
    if (u.protocol !== "https:" || u.username || u.password || u.port || !u.hostname.includes(".")) throw new Error();
    website = `https://${u.hostname.toLowerCase()}`;
  } catch {
    errors.push("Website: the partner's https address, e.g. https://shop.example.ng");
  }
  if (disclosure.length < 10 || disclosure.length > 500) errors.push("Disclosure: 10–500 characters, shown to shoppers before they leave NutriLens.");
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { id, name, website, disclosure, active: f.active === "yes" || f.active === "on" } };
}

/** The offer URL must be https on the partner's website host or one of its subdomains. */
export function offerUrlProblem(raw: string, partnerWebsite: string): string | null {
  let u: URL;
  let host: string;
  try {
    u = new URL(raw.trim());
    host = new URL(partnerWebsite).hostname.toLowerCase();
  } catch {
    return "url isn't a valid address";
  }
  if (u.protocol !== "https:") return "url must start with https://";
  if (u.username || u.password) return "url can't contain a user name or password";
  if (u.port) return "url can't use a custom port";
  const h = u.hostname.toLowerCase();
  if (h !== host && !h.endsWith(`.${host}`)) return `url must be on ${host}`;
  if (u.href.length > 2000) return "url is too long";
  return null;
}

/** "1,250.50" → 125050 kobo. Null if not a positive amount. */
export function nairaToKobo(raw: string): number | null {
  const s = raw.trim().replace(/^₦/, "").replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const kobo = Math.round(Number(s) * 100);
  if (!Number.isFinite(kobo) || kobo <= 0 || kobo > MAX_NAIRA * 100) return null;
  return kobo;
}

/** A date (YYYY-MM-DD) or ISO date-time that isn't in the future. */
export function parseAsOf(raw: string, now = new Date()): Date | null {
  const s = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(s)) return null;
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00Z` : s.replace(" ", "T"));
  if (Number.isNaN(d.getTime())) return null;
  // A little clock slack, never a future price.
  if (d.getTime() > now.getTime() + 5 * 60_000) return null;
  return d;
}

export function isFresh(asOf: Date, now = new Date()): boolean {
  return asOf.getTime() <= now.getTime() + 5 * 60_000 && now.getTime() - asOf.getTime() <= OFFER_MAX_AGE_DAYS * 86_400_000;
}

export function formatNaira(kobo: number): string {
  return `₦${(kobo / 100).toLocaleString("en-NG", { minimumFractionDigits: kobo % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
}

// ---------------------------------------------------------------- public reads

export interface PublicOffer {
  id: string;
  partnerName: string;
  disclosure: string;
  priceKobo: number;
  asOf: Date;
}

const freshFrom = () => new Date(Date.now() - OFFER_MAX_AGE_DAYS * 86_400_000);
const notFuture = () => new Date(Date.now() + 5 * 60_000);

/** Live offers for one product, cheapest first. Never returns the URL: links go through /go. */
export async function offersForProduct(productId: string): Promise<PublicOffer[]> {
  if (!PRODUCT_ID.test(productId)) return [];
  const db = await getDb();
  const rows = await db
    .select({ o: schema.offers, p: schema.partners })
    .from(schema.offers)
    .innerJoin(schema.partners, eq(schema.partners.id, schema.offers.partnerId))
    .where(
      and(
        eq(schema.offers.productId, productId),
        eq(schema.offers.active, true),
        eq(schema.partners.active, true),
        gte(schema.offers.asOf, freshFrom()),
        lt(schema.offers.asOf, notFuture()),
      ),
    )
    .orderBy(asc(schema.offers.priceKobo), asc(schema.partners.name))
    .limit(10);
  return rows.map(({ o, p }) => ({ id: o.id, partnerName: p.name, disclosure: p.disclosure, priceKobo: o.priceKobo, asOf: o.asOf }));
}

/** The stored URL for a live offer, or null (unknown, inactive, stale, partner off). */
export async function offerTarget(offerId: string): Promise<string | null> {
  if (!ID.test(offerId)) return null;
  const db = await getDb();
  const [row] = await db
    .select({ url: schema.offers.url, website: schema.partners.website, asOf: schema.offers.asOf })
    .from(schema.offers)
    .innerJoin(schema.partners, eq(schema.partners.id, schema.offers.partnerId))
    .where(and(eq(schema.offers.id, offerId), eq(schema.offers.active, true), eq(schema.partners.active, true)))
    .limit(1);
  if (!row || !isFresh(row.asOf)) return null;
  // Belt and braces: re-check the stored URL against the partner's site before following it.
  if (offerUrlProblem(row.url, row.website)) return null;
  return row.url;
}

/** One more click today for this offer. No user id, no IP. */
export async function countClick(offerId: string): Promise<void> {
  if (!ID.test(offerId)) return;
  const db = await getDb();
  const day = new Date().toISOString().slice(0, 10);
  await db
    .insert(schema.offerClicks)
    .values({ day, offerId, count: 1 })
    .onConflictDoUpdate({ target: [schema.offerClicks.day, schema.offerClicks.offerId], set: { count: sql`${schema.offerClicks.count} + 1` } });
}

// ---------------------------------------------------------------- admin (A5)

const isAdmin = (s: Session) => s.role === "admin";

export async function listPartners() {
  const db = await getDb();
  return db.select().from(schema.partners).orderBy(asc(schema.partners.name));
}

export async function getPartner(id: string) {
  if (!/^[a-z0-9-]{2,40}$/.test(id)) return null;
  const db = await getDb();
  const [p] = await db.select().from(schema.partners).where(eq(schema.partners.id, id)).limit(1);
  return p ?? null;
}

/** Creates (mode "create") or edits a partner. The id never changes. */
export async function savePartner(session: Session, input: PartnerInput, mode: "create" | "edit"): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isAdmin(session)) return { ok: false, error: "Only admins can manage partners." };
  const db = await getDb();
  if (mode === "create") {
    const rows = await db.insert(schema.partners).values(input).onConflictDoNothing().returning({ id: schema.partners.id });
    if (!rows.length) return { ok: false, error: "A partner with that id already exists." };
    await audit("partner.created", { actorId: session.userId, target: `partner:${input.id}`, metadata: { website: input.website, active: input.active } });
    return { ok: true };
  }
  const before = await getPartner(input.id);
  if (!before) return { ok: false, error: "That partner doesn't exist." };
  await db
    .update(schema.partners)
    .set({ name: input.name, website: input.website, disclosure: input.disclosure, active: input.active })
    .where(eq(schema.partners.id, input.id));
  const changed = (["name", "website", "disclosure", "active"] as const).filter((k) => before[k] !== input[k]);
  await audit("partner.updated", { actorId: session.userId, target: `partner:${input.id}`, metadata: { changed, website: input.website, active: input.active } });
  return { ok: true };
}

export interface ImportResult {
  imported: number;
  problems: string[];
}

/**
 * Price import (CSV): partner_id, barcode or product_id, price_naira, url, as_of.
 * One offer per partner + product: a newer row replaces the stored price.
 */
export async function importOffers(session: Session, text: string, now = new Date()): Promise<ImportResult | { error: string }> {
  if (!isAdmin(session)) return { error: "Only admins can import prices." };
  const { header, records } = csvRecords(text, 2000);
  const missing = ["partner_id", "price_naira", "url", "as_of"].filter((c) => !header.includes(c));
  if (!header.includes("barcode") && !header.includes("product_id")) missing.push("barcode or product_id");
  if (missing.length) return { error: `Missing columns: ${missing.join(", ")}.` };
  if (!records.length) return { error: "The CSV has no rows under the header." };

  const db = await getDb();
  const partners = new Map((await listPartners()).map((p) => [p.id, p]));
  const barcodes = [...new Set(records.map((r) => (r.barcode ?? "").trim()).filter((b) => /^\d{8,14}$/.test(b)))];
  const byBarcode = new Map<string, string>();
  if (barcodes.length) {
    const rows = await db
      .select({ id: schema.products.id, barcode: schema.products.barcode })
      .from(schema.products)
      .where(and(inArray(schema.products.barcode, barcodes), isNull(schema.products.mergedIntoId)));
    for (const r of rows) if (r.barcode) byBarcode.set(r.barcode, r.id);
  }
  const ids = [...new Set(records.map((r) => (r.product_id ?? "").trim()).filter((id) => PRODUCT_ID.test(id)))];
  const known = new Set<string>();
  if (ids.length) {
    const rows = await db
      .select({ id: schema.products.id })
      .from(schema.products)
      .where(and(inArray(schema.products.id, ids), isNull(schema.products.mergedIntoId)));
    for (const r of rows) known.add(r.id);
  }

  let imported = 0;
  const problems: string[] = [];
  for (const [i, rec] of records.entries()) {
    const line = i + 2;
    const errs: string[] = [];
    const partner = partners.get((rec.partner_id ?? "").trim().toLowerCase());
    if (!partner) errs.push("unknown partner_id");
    const pid = (rec.product_id ?? "").trim();
    const bc = (rec.barcode ?? "").trim();
    const productId = pid ? (known.has(pid) ? pid : null) : bc ? (byBarcode.get(bc) ?? null) : null;
    if (!productId) errs.push(pid ? `no product with id ${pid.slice(0, 80)}` : bc ? `no product with barcode ${bc.slice(0, 14)}` : "give a barcode or product_id");
    const priceKobo = nairaToKobo(rec.price_naira ?? "");
    if (priceKobo === null) errs.push("price_naira must be a number above 0");
    const asOf = parseAsOf(rec.as_of ?? "", now);
    if (!asOf) errs.push("as_of must be a date like 2026-11-10, not in the future");
    const url = (rec.url ?? "").trim();
    if (partner) {
      const p = offerUrlProblem(url, partner.website);
      if (p) errs.push(p);
    }
    if (errs.length || !partner || !productId || priceKobo === null || !asOf) {
      problems.push(`Line ${line}: ${errs.join("; ")}.`);
      continue;
    }
    const cleanUrl = new URL(url).href;
    const [row] = await db
      .insert(schema.offers)
      .values({ partnerId: partner.id, productId, priceKobo, url: cleanUrl, asOf, active: true })
      .onConflictDoUpdate({
        target: [schema.offers.partnerId, schema.offers.productId],
        set: { priceKobo, url: cleanUrl, asOf, active: true, updatedAt: new Date() },
      })
      .returning({ id: schema.offers.id });
    await audit("offer.imported", {
      actorId: session.userId,
      target: `offer:${row!.id}`,
      metadata: { partner: partner.id, productId, priceKobo, asOf: asOf.toISOString() },
    });
    imported++;
  }
  await audit("offer.import_finished", { actorId: session.userId, metadata: { imported, problems: problems.length } });
  return { imported, problems };
}

export async function setOfferActive(session: Session, offerId: string, active: boolean): Promise<boolean> {
  if (!isAdmin(session) || !ID.test(offerId)) return false;
  const db = await getDb();
  const rows = await db.update(schema.offers).set({ active, updatedAt: new Date() }).where(eq(schema.offers.id, offerId)).returning({ id: schema.offers.id });
  if (!rows.length) return false;
  await audit(active ? "offer.activated" : "offer.deactivated", { actorId: session.userId, target: `offer:${offerId}` });
  return true;
}

/** Offers with their clicks over the last 30 days (admin reporting). */
export async function adminListOffers(limit = 200) {
  const db = await getDb();
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  const clicks = sql<number>`coalesce((SELECT sum(c.count) FROM offer_clicks c WHERE c.offer_id = ${schema.offers.id} AND c.day >= ${since}), 0)`;
  const rows = await db
    .select({ o: schema.offers, partner: schema.partners.name, clicks })
    .from(schema.offers)
    .innerJoin(schema.partners, eq(schema.partners.id, schema.offers.partnerId))
    .orderBy(desc(schema.offers.updatedAt))
    .limit(limit);
  return rows.map((r) => ({ ...r, clicks: Number(r.clicks), fresh: isFresh(r.o.asOf) }));
}
