/**
 * Seeds packaged products from Open Food Facts snapshots, so search and browse have real
 * products before anyone has scanned them: popular-products.json (curated) and
 * nigeria-products.json (everything OFF has for Nigeria, incomplete entries included; refresh
 * with scripts/ops/fetch-off-nigeria.ts). Admins can also seed from /admin/off.
 *
 * They are stored exactly like a live OFF barcode import (catalogue.ts importOff): status
 * "unverified", source "off", id "off-<barcode>", with OFF attribution. So they are shown with
 * the "not yet checked" note and are never offered as alternatives until a reviewer verifies
 * them against a real pack (D4/D5). Pack sizes and recipes can differ from what is sold in
 * Nigeria; the snapshot prefers Nigerian-tagged entries where OFF has them.
 *
 * No "server-only" import: also run from scripts/ops/seed-popular.ts against production.
 */
import { completenessOf, normaliseLabel, normalize, parseIngredients, type ProductKind } from "@nutrilens/rules";
import { eq, inArray, schema, type Db } from "@nutrilens/db";
import { mapOffProduct, type OffImport } from "./off-map";
import { removedBarcodes } from "./removed-products";
import nigeria from "./nigeria-products.json";
import data from "./popular-products.json";

export interface PopularEntry {
  gtin: string;
  /** Cleaner display values than OFF's community-entered ones (nutrition is never overridden). */
  name?: string;
  brand?: string;
  categoryId?: string;
  /** e.g. "food" for drink powders: their label values are per 100 g of powder. */
  kind?: ProductKind;
  packSize?: number;
  /** The day this entry was read, when it joined the snapshot after it was built (fetch-off-nigeria.ts --add). */
  fetchedAt?: string;
  product: Record<string, unknown>;
}

export interface Snapshot {
  fetchedAt: string;
  source: string;
  licence: string;
  products: PopularEntry[];
}

/** Hand-curated well-known products, with cleaned names and checked categories. */
export const POPULAR_SNAPSHOT = data as Snapshot;

/**
 * Everything OFF has for Nigeria (tagged Nigeria, GS1 prefix 615, brands common here), as
 * fetched by scripts/ops/fetch-off-nigeria.ts. Many entries are incomplete (no ingredients or
 * nutrition): they still help search and scanning, and the product page says what's missing.
 */
export const NIGERIA_SNAPSHOT = nigeria as Snapshot;

/** Curated first, so its cleaner names win when both snapshots have a barcode. */
export const SNAPSHOTS: Snapshot[] = [POPULAR_SNAPSHOT, NIGERIA_SNAPSHOT];

/**
 * The hand-curated list is of products the team found on Nigerian shelves: they count as sold
 * in Nigeria for search (fix plan P1-01), even when OFF doesn't tag them. That isn't proof of
 * the Nigerian recipe, so without a 615 barcode or NAFDAC number results still say "check the pack".
 */
const CURATED = new Set(POPULAR_SNAPSHOT.products.map((p) => p.gtin));

/** The OFF record mapped to our shape, with the curated overrides applied. */
export function popularImport(e: PopularEntry, fetchedAt = POPULAR_SNAPSHOT.fetchedAt): OffImport | null {
  const mapped = mapOffProduct(e.gtin, { status: 1, product: e.product });
  if (!mapped) return null;
  const off =
    CURATED.has(e.gtin) && mapped.facts && !mapped.facts.countries.includes("nigeria")
      ? { ...mapped, facts: { ...mapped.facts, countries: ["nigeria", ...mapped.facts.countries] } }
      : mapped;
  const kind = e.kind ?? off.kind;
  // Unit handling depends on food/drink, so a changed kind is normalised again.
  const normalised = kind === off.kind ? off.normalised : normaliseLabel({ kind, basis: off.basis, servingSize: off.servingSize, ...off.label, extra: off.extraInput });
  const notes = [...normalised.notes];
  for (const n of ["From Open Food Facts; not yet checked by NutriLens.", `Added from an Open Food Facts snapshot (${fetchedAt}).`]) if (!notes.includes(n)) notes.push(n);
  return {
    ...off,
    kind,
    name: e.name ?? off.name,
    brand: e.brand ?? off.brand,
    categoryId: e.categoryId ?? off.categoryId,
    packSize: e.packSize ?? off.packSize,
    normalised: { ...normalised, notes },
  };
}

/** The product-row facts an import carries (migration 0013). `checkedOn`: the data's date. */
export function factColumns(imp: OffImport, checkedOn?: string) {
  const f = imp.facts;
  const at = checkedOn ? new Date(`${checkedOn}T00:00:00Z`) : new Date();
  return {
    countries: f?.countries ?? [],
    certifications: f?.certifications ?? [],
    nafdac: f?.nafdac ?? null,
    manufacturer: f?.manufacturer ?? null,
    madeIn: f?.madeIn ?? null,
    lastCheckedAt: Number.isNaN(at.getTime()) ? new Date() : at,
  };
}

/**
 * Brings product facts (countries of sale, certification marks, NAFDAC number) up to date from
 * the snapshots for products imported before migration 0013 stored them. Only fills what is
 * empty; idempotent. Returns how many products changed.
 */
export async function backfillSnapshotFacts(db: Db, snapshots: Snapshot[] = SNAPSHOTS): Promise<number> {
  const byBarcode = new Map<string, { e: PopularEntry; fetchedAt: string }>();
  for (const x of snapshotEntries(snapshots)) byBarcode.set(x.e.gtin, x);
  const rows = await db
    .select({ id: schema.products.id, barcode: schema.products.barcode, countries: schema.products.countries, nafdac: schema.products.nafdac, certifications: schema.products.certifications })
    .from(schema.products)
    .where(eq(schema.products.source, "off"));
  let changed = 0;
  for (const r of rows) {
    if (!r.barcode || r.countries.length) continue;
    const x = byBarcode.get(r.barcode);
    const off = x ? popularImport(x.e, x.fetchedAt) : null;
    if (!off?.facts) continue;
    const { countries, certifications, nafdac, manufacturer, madeIn } = off.facts;
    if (!countries.length && !certifications.length && !nafdac) continue;
    await db
      .update(schema.products)
      .set({ countries, certifications: r.certifications.length ? r.certifications : certifications, nafdac: r.nafdac ?? nafdac, manufacturer, madeIn })
      .where(eq(schema.products.id, r.id));
    changed++;
  }
  return changed;
}

/** Every snapshot entry once (first snapshot wins), with the snapshot date it came from. */
export function snapshotEntries(snapshots: Snapshot[] = SNAPSHOTS): { e: PopularEntry; fetchedAt: string }[] {
  const seen = new Set<string>();
  const out: { e: PopularEntry; fetchedAt: string }[] = [];
  for (const s of snapshots)
    for (const e of s.products) {
      if (seen.has(e.gtin)) continue;
      seen.add(e.gtin);
      out.push({ e, fetchedAt: e.fetchedAt ?? s.fetchedAt });
    }
  return out;
}

/** Idempotent: skips barcodes already in the catalogue (ours or imported). Returns how many were added. */
export async function seedPopularProducts(db: Db, snapshots: Snapshot[] = SNAPSHOTS): Promise<number> {
  const entries = snapshotEntries(snapshots);
  const taken = new Set<string | null>();
  for (let i = 0; i < entries.length; i += 500) {
    const chunk = entries.slice(i, i + 500).map(({ e }) => e.gtin);
    for (const r of await db.select({ b: schema.products.barcode }).from(schema.products).where(inArray(schema.products.barcode, chunk))) taken.add(r.b);
  }
  // Removed in the clean-up of 2026-11-26: a restart must not bring them back.
  for (const b of await removedBarcodes(db, entries.map(({ e }) => e.gtin))) taken.add(b);
  const cats = new Map((await db.select().from(schema.categories)).map((c) => [c.id, c.name]));
  let added = 0;
  for (const { e, fetchedAt } of entries) {
    if (taken.has(e.gtin)) continue;
    const off = popularImport(e, fetchedAt);
    if (!off || off.categoryId === "alcohol") continue;
    const categoryId = cats.has(off.categoryId) ? off.categoryId : "uncategorised";
    const categoryName = cats.get(categoryId) ?? "Not yet categorised";
    const ingredients = off.ingredientsText ? parseIngredients(off.ingredientsText).items.map((i) => i.text) : [];
    const id = `off-${off.gtin}`;
    try {
      await db.transaction(async (tx) => {
        await tx.insert(schema.products).values({
          id,
          barcode: off.gtin,
          status: "unverified",
          source: "off",
          categoryId,
          searchText: normalize(`${off.name} ${off.brand} ${categoryName}`).slice(0, 500),
          ...factColumns(off, fetchedAt),
        });
        const [v] = await tx
          .insert(schema.productVersions)
          .values({
            productId: id,
            versionNo: 1,
            status: "live",
            categoryId,
            kind: off.kind,
            name: off.name,
            brand: off.brand,
            packSize: off.packSize,
            ingredientsText: off.ingredientsText,
            mayContain: off.mayContain,
            labelBasis: off.basis,
            servingSize: off.servingSize,
            label: off.label,
            energyKcal: off.normalised.nutr.energy_kcal,
            fatG: off.normalised.nutr.fat_g,
            saturatesG: off.normalised.nutr.saturates_g,
            sugarsG: off.normalised.nutr.sugars_g,
            saltG: off.normalised.nutr.salt_g,
            carbsG: off.normalised.carbs_g,
            proteinG: off.normalised.protein_g,
            fibreG: off.normalised.fibre_g,
            extra: off.normalised.extra,
            notes: off.normalised.notes,
            problems: off.normalised.problems,
            completeness: completenessOf({ name: off.name, brand: off.brand, packSize: off.packSize, ingredients, nutr: off.normalised.nutr, categoryId }),
            needsSecondReview: false,
            source: "off",
            sourceRef: off.sourceRef,
          })
          .returning({ id: schema.productVersions.id });
        await tx.update(schema.products).set({ currentVersionId: v!.id }).where(eq(schema.products.id, id));
      });
    } catch {
      // Added meanwhile (a live scan imported it, or another seed run): theirs stands.
      continue;
    }
    added++;
  }
  return added;
}

/**
 * The rest of the label (alcohol %, caffeine, iron, trans fat…) for products imported before
 * migration 0013 stored it (Retest 1 P2-11, P2-12, P2-13). Versions are immutable, so each
 * product that gains values gets a new live version, identical but for `extra`, and the old one
 * is superseded. The review fields are copied, so a bulk-verified record stays "Auto-checked"
 * and never becomes "Checked against pack". Idempotent. Returns how many products changed.
 */
export async function backfillSnapshotExtras(db: Db, snapshots: Snapshot[] = SNAPSHOTS): Promise<number> {
  const byBarcode = new Map<string, { e: PopularEntry; fetchedAt: string }>();
  for (const x of snapshotEntries(snapshots)) byBarcode.set(x.e.gtin, x);
  const rows = await db
    .select({ p: schema.products, v: schema.productVersions })
    .from(schema.products)
    .innerJoin(schema.productVersions, eq(schema.productVersions.id, schema.products.currentVersionId))
    .where(eq(schema.products.source, "off"));
  let changed = 0;
  for (const { p, v } of rows) {
    if (!p.barcode || p.mergedIntoId) continue;
    const have = Object.keys(v.extra ?? {}).filter((k) => k !== "sodium_mg");
    if (have.length) continue;
    const x = byBarcode.get(p.barcode);
    const off = x ? popularImport(x.e, x.fetchedAt) : null;
    const extra = off?.normalised.extra ?? {};
    if (!Object.keys(extra).some((k) => k !== "sodium_mg")) continue;
    const { id: _id, versionNo, createdAt: _c, ...rest } = v;
    void _id;
    void _c;
    try {
      await db.transaction(async (tx) => {
        const all = await tx.select({ n: schema.productVersions.versionNo }).from(schema.productVersions).where(eq(schema.productVersions.productId, p.id));
        const next = Math.max(versionNo, ...all.map((r) => r.n)) + 1;
        const [nv] = await tx
          .insert(schema.productVersions)
          .values({ ...rest, versionNo: next, baseVersionId: v.id, status: "live", needsSecondReview: false, extra: { ...v.extra, ...extra } })
          .returning({ id: schema.productVersions.id });
        await tx.update(schema.productVersions).set({ status: "superseded" }).where(eq(schema.productVersions.id, v.id));
        await tx.update(schema.products).set({ currentVersionId: nv!.id, updatedAt: new Date() }).where(eq(schema.products.id, p.id));
      });
      changed++;
    } catch {
      // Edited meanwhile: the editor's version stands.
    }
  }
  return changed;
}
