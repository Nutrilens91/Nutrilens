/**
 * Daily Foodinfo sync: one page of Foodinfo's list (100 products) a day, in turn, so the whole
 * catalogue our plan can see is walked every few days and never fetched at once.
 * No "server-only" import: scripts/ops/import-foodinfo.ts uses it too.
 *
 * For each product on the page:
 * - not in our catalogue: added, unverified, with Foodinfo attribution (as the import does);
 * - ours from Foodinfo and untouched by staff: brought in line with Foodinfo's current data
 *   (label values, vitamins and minerals, ingredients, pack picture). Versions are immutable, so
 *   a change makes a new live version and the old one is superseded;
 * - anything staff have edited, verified or rejected, or that came from another source: left as
 *   it is (a Foodinfo product still gets its picture).
 *
 * A list page is one request and no product lookups (foodinfo.ts counts both).
 */
import { eq, schema, type Db } from "@nutrilens/db";
import { importVersionValues, storeExternalProduct } from "./external-import";
import { FOODINFO_PAGE_SIZE, foodinfoSettings, listFoodinfoPage, type FoodinfoError, type FoodinfoSettings } from "./foodinfo";
import { mapFoodinfoProduct } from "./foodinfo-map";

/** The next page to fetch lives in rate_limits, next to the Foodinfo budget (count = page). */
const CURSOR_KEY = "foodinfo:sync_page";

export async function foodinfoSyncCursor(db: Db): Promise<number> {
  const [r] = await db.select({ count: schema.rateLimits.count }).from(schema.rateLimits).where(eq(schema.rateLimits.key, CURSOR_KEY)).limit(1);
  return Math.max(1, r?.count ?? 1);
}

async function saveCursor(db: Db, page: number): Promise<void> {
  // window_start is touched each time: the nightly clean-up drops rows idle for 40 days.
  const windowStart = new Date();
  await db
    .insert(schema.rateLimits)
    .values({ key: CURSOR_KEY, windowStart, count: page })
    .onConflictDoUpdate({ target: schema.rateLimits.key, set: { count: page, windowStart } });
}

export type FoodinfoSyncResult =
  | {
      result: "ok";
      page: number;
      /** Products on the page. */
      listed: number;
      added: number;
      /** Ours, brought in line with Foodinfo's data (a new live version). */
      updated: number;
      /** Pack pictures set or changed. */
      images: number;
      /** Ours and already the same as Foodinfo's. */
      unchanged: number;
      /** In the catalogue but not ours to change: edited or reviewed by staff, or from another source. */
      kept: number;
      /** Not usable: no real barcode, no name, delisted, or removed from our catalogue. */
      skipped: number;
      /** New to us, but not made in the country FOODINFO_MADE_IN names: not added. */
      leftOut: number;
      nextPage: number;
    }
  | { result: FoodinfoError; page: number };

/** Equal as stored: key order and null/undefined don't matter. */
function same(a: unknown, b: unknown): boolean {
  const norm = (v: unknown): unknown =>
    v === undefined || v === null
      ? null
      : Array.isArray(v)
        ? v.map(norm)
        : typeof v === "object"
          ? Object.fromEntries(
              Object.entries(v as Record<string, unknown>)
                .filter(([, x]) => x !== undefined && x !== null)
                .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
                .map(([k, x]) => [k, norm(x)]),
            )
          : v;
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

const DATA_FIELDS = [
  "name", "brand", "packSize", "ingredientsText", "mayContain", "labelBasis", "servingSize", "label",
  "energyKcal", "fatG", "saturatesG", "sugarsG", "saltG", "carbsG", "proteinG", "fibreG", "extra", "problems",
] as const;

/**
 * Fetches one page and applies it. Without `page` it takes the next page in turn and moves on
 * (back to page 1 after the last); with `page` it does that page and leaves the turn alone.
 */
export async function syncFoodinfoPage(db: Db, s: FoodinfoSettings = foodinfoSettings(), page?: number): Promise<FoodinfoSyncResult> {
  const inTurn = page === undefined;
  let at = page ?? (await foodinfoSyncCursor(db));
  let items = await listFoodinfoPage(db, at, s);
  // Past the last page (the list shrank, or yesterday's page was exactly full): start again.
  if (inTurn && Array.isArray(items) && !items.length && at > 1) {
    at = 1;
    items = await listFoodinfoPage(db, at, s);
  }
  if (typeof items === "string") return { result: items, page: at };

  const out = { result: "ok" as const, page: at, listed: items.length, added: 0, updated: 0, images: 0, unchanged: 0, kept: 0, skipped: 0, leftOut: 0, nextPage: at };
  for (const item of items) {
    const imp = mapFoodinfoProduct(item);
    if (!imp) {
      out.skipped++;
      continue;
    }
    const [p] = await db.select().from(schema.products).where(eq(schema.products.barcode, imp.gtin)).limit(1);
    if (!p) {
      if (s.madeIn && !(imp.facts?.madeIn ?? "").toLowerCase().includes(s.madeIn.toLowerCase())) {
        out.leftOut++;
        continue;
      }
      if (await storeExternalProduct(db, imp, "foodinfo")) out.added++;
      else out.skipped++;
      continue;
    }
    if (p.source !== "foodinfo" || p.mergedIntoId) {
      out.kept++;
      continue;
    }
    const image = imp.imageUrl ?? null;
    if (image && image !== p.imageUrl) {
      await db.update(schema.products).set({ imageUrl: image }).where(eq(schema.products.id, p.id));
      out.images++;
    }
    // Foodinfo's own category and processing grade (migration 0022), stored the way the picture
    // is: on the product, with no new version and at no extra lookup.
    const sourceCategory = imp.sourceCategory ?? null;
    const processingGrade = imp.processingGrade ?? null;
    if ((sourceCategory && sourceCategory !== p.sourceCategory) || (processingGrade && processingGrade !== p.processingGrade)) {
      await db
        .update(schema.products)
        .set({ sourceCategory: sourceCategory ?? p.sourceCategory, processingGrade: processingGrade ?? p.processingGrade })
        .where(eq(schema.products.id, p.id));
    }
    const [v] = p.currentVersionId ? await db.select().from(schema.productVersions).where(eq(schema.productVersions.id, p.currentVersionId)).limit(1) : [];
    // Only an import nobody has touched follows Foodinfo. A category or food/drink change made
    // on our side (categorise-apply.ts) is kept: the label is then normalised differently.
    if (!v || p.status !== "unverified" || v.status !== "live" || v.source !== "foodinfo" || v.createdBy || v.kind !== imp.kind) {
      out.kept++;
      continue;
    }
    const fresh = importVersionValues(imp, v.categoryId);
    const [importCat] = await db.select({ id: schema.categories.id }).from(schema.categories).where(eq(schema.categories.id, imp.categoryId)).limit(1);
    const sameCategory = (importCat ? imp.categoryId : "uncategorised") === v.categoryId;
    // The notes say how the category was found: only ours to rewrite when it is still Foodinfo's.
    const notes = sameCategory ? fresh.notes : v.notes;
    if (DATA_FIELDS.every((k) => same(v[k], fresh[k])) && same(v.notes, notes)) {
      await db.update(schema.products).set({ lastCheckedAt: new Date() }).where(eq(schema.products.id, p.id));
      out.unchanged++;
      continue;
    }
    const { id: _id, versionNo, createdAt: _c, ...rest } = v;
    void _id;
    void _c;
    try {
      await db.transaction(async (tx) => {
        const all = await tx.select({ n: schema.productVersions.versionNo }).from(schema.productVersions).where(eq(schema.productVersions.productId, p.id));
        const next = Math.max(versionNo, ...all.map((r) => r.n)) + 1;
        const [nv] = await tx
          .insert(schema.productVersions)
          .values({
            ...rest,
            ...fresh,
            notes,
            versionNo: next,
            baseVersionId: v.id,
            status: "live",
            needsSecondReview: false,
          })
          .returning({ id: schema.productVersions.id });
        await tx.update(schema.productVersions).set({ status: "superseded" }).where(eq(schema.productVersions.id, v.id));
        await tx.update(schema.products).set({ currentVersionId: nv!.id, updatedAt: new Date(), lastCheckedAt: new Date() }).where(eq(schema.products.id, p.id));
      });
      out.updated++;
    } catch {
      // Edited meanwhile: the editor's version stands.
      out.kept++;
    }
  }
  out.nextPage = items.length < FOODINFO_PAGE_SIZE ? 1 : at + 1;
  if (inTurn) await saveCursor(db, out.nextPage);
  return out;
}
