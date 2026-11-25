import "server-only";
import { randomBytes } from "node:crypto";
import { and, count, desc, eq, gte, inArray, isNull, schema, sql, withStaff, type Db, type Tx } from "@nutrilens/db";
import { extraLabel, prepare, productSlug, secondReviewReasons, type ProductInput } from "@/lib/product-form";
import { searchTextFor } from "./catalogue";
import { getActiveRules } from "./rules-store";
import { getDb } from "./db";
import { audit } from "./ops";
import type { Session } from "./session";

/**
 * Catalogue editor (A3) with the four-eyes rule (A2). Staff only: every function takes the
 * staff Session (callers use requireStaff()). Every save creates a new immutable version;
 * the database refuses edits to old versions and self-approval (migration 0003).
 */

type Version = typeof schema.productVersions.$inferSelect;
type ProductRow = typeof schema.products.$inferSelect;

export type ProposeResult =
  | { ok: true; productId: string; status: "live" | "pending"; reasons: string[] }
  | { ok: false; errors: string[] };

/** Safety alerts (H15) for people who saved or recently ate this product. Lazy import: no module cycle. */
async function queueProductReassess(productId: string, key: string) {
  await (await import("./reassess")).queueReassess({ reason: "product", productIds: [productId], key: `product:${key}` });
}

function isStaff(s: Session) {
  return s.role === "admin" || s.role === "reviewer";
}

async function liveVersion(db: Db | Tx, p: ProductRow): Promise<Version | null> {
  if (!p.currentVersionId) return null;
  const [v] = await db.select().from(schema.productVersions).where(eq(schema.productVersions.id, p.currentVersionId)).limit(1);
  return v ?? null;
}

function versionValues(v: ProductInput, prep: ReturnType<typeof prepare>) {
  const n = prep.normalised;
  return {
    categoryId: v.categoryId,
    kind: v.kind,
    name: v.name,
    brand: v.brand,
    packSize: v.packSize,
    ingredientsText: v.ingredientsText,
    mayContain: v.mayContain,
    labelBasis: v.basis,
    servingSize: v.servingSize,
    label: { ...v.label, ...extraLabel(v) },
    extra: n.extra,
    energyKcal: n.nutr.energy_kcal,
    fatG: n.nutr.fat_g,
    saturatesG: n.nutr.saturates_g,
    sugarsG: n.nutr.sugars_g,
    saltG: n.nutr.salt_g,
    carbsG: n.carbs_g,
    proteinG: n.protein_g,
    fibreG: n.fibre_g,
    notes: n.notes,
    problems: n.problems,
    completeness: prep.completeness,
    verifies: v.verify,
  };
}

/**
 * Creates a product (productId undefined) or proposes a new version of one.
 * `baseVersionId` must be the live version the editor started from (stale-edit guard).
 */
export async function proposeVersion(
  session: Session,
  input: ProductInput,
  opts: { productId?: string; baseVersionId?: string | null; source?: "nutrilens" | "import" | "submission" } = {},
): Promise<ProposeResult> {
  if (!isStaff(session)) return { ok: false, errors: ["Staff only."] };
  const db = await getDb();
  const rules = await getActiveRules();
  const prep = prepare(input);
  const [cat] = await db.select().from(schema.categories).where(eq(schema.categories.id, input.categoryId)).limit(1);
  if (!cat) return { ok: false, errors: ["That category doesn't exist."] };
  // Plausibility (D2): implausible panels can be saved as drafts, never published as verified.
  if (input.verify && prep.normalised.problems.length)
    return { ok: false, errors: ["Fix the flagged nutrition values before marking this verified:", ...prep.normalised.problems] };
  if (input.verify && prep.completeness < 5) return { ok: false, errors: ["A verified product needs at least 5 of the 6 completeness fields."] };

  let result: ProposeResult;
  try {
    result = await db.transaction(async (tx) => {
      let product: ProductRow;
      let live: Version | null = null;
      if (!opts.productId) {
        if (input.barcode) {
          const [dupe] = await tx
            .select({ id: schema.products.id })
            .from(schema.products)
            .where(and(eq(schema.products.barcode, input.barcode), isNull(schema.products.mergedIntoId)))
            .limit(1);
          if (dupe) return { ok: false as const, errors: [`Barcode ${input.barcode} already belongs to product ${dupe.id}. Edit that one instead.`] };
        }
        const id = productSlug(input.brand, input.name, randomBytes(4).toString("hex"));
        [product] = (await tx
          .insert(schema.products)
          .values({ id, barcode: input.barcode, status: "pending", source: "nutrilens", categoryId: input.categoryId, searchText: "" })
          .returning()) as [ProductRow];
      } else {
        const [p] = await tx.select().from(schema.products).where(eq(schema.products.id, opts.productId)).limit(1);
        if (!p || p.mergedIntoId) return { ok: false as const, errors: ["That product doesn't exist or was merged."] };
        product = p;
        if ((p.currentVersionId ?? null) !== (opts.baseVersionId ?? null))
          return { ok: false as const, errors: ["Someone changed this product while you were editing. Reload the page and make your change again."] };
        const [pending] = await tx
          .select({ id: schema.productVersions.id })
          .from(schema.productVersions)
          .where(and(eq(schema.productVersions.productId, p.id), eq(schema.productVersions.status, "pending")))
          .limit(1);
        if (pending) return { ok: false as const, errors: ["A change to this product is already waiting for approval. Approve or reject it first."] };
        live = await liveVersion(tx, p);
      }

      const liveValues = live
        ? {
            kind: live.kind,
            ingredientsText: live.ingredientsText,
            mayContain: live.mayContain,
            categoryId: live.categoryId,
            nutr: { energy_kcal: live.energyKcal, fat_g: live.fatG, saturates_g: live.saturatesG, sugars_g: live.sugarsG, salt_g: live.saltG },
          }
        : null;
      const reasons = secondReviewReasons(liveValues, input, prep.normalised.nutr, product.status === "verified", rules);
      const needsSecondReview = reasons.length > 0;
      const [{ max }] = (await tx
        .select({ max: sql<number>`coalesce(max(${schema.productVersions.versionNo}), 0)` })
        .from(schema.productVersions)
        .where(eq(schema.productVersions.productId, product.id))) as [{ max: number }];

      const [v] = await tx
        .insert(schema.productVersions)
        .values({
          productId: product.id,
          versionNo: Number(max) + 1,
          baseVersionId: product.currentVersionId,
          status: needsSecondReview ? "pending" : "live",
          needsSecondReview,
          source: opts.source ?? "nutrilens",
          createdBy: session.userId,
          ...versionValues(input, prep),
        })
        .returning();
      if (!needsSecondReview) await publish(tx, product, v!, cat.name);
      // Product facts (NAFDAC number, maker, marks, allergens reviewed): staff-entered, audited.
      if (input.facts)
        await tx
          .update(schema.products)
          .set({
            nafdac: input.facts.nafdac,
            manufacturer: input.facts.manufacturer,
            madeIn: input.facts.madeIn,
            certifications: input.facts.certifications,
            allergensReviewed: input.facts.allergensReviewed,
            originConfirmed: input.facts.originConfirmed,
            ...(input.facts.nafdac ? { countries: sql`(SELECT jsonb_agg(DISTINCT x) FROM jsonb_array_elements_text(${schema.products.countries} || '["nigeria"]'::jsonb) x)` } : {}),
          })
          .where(eq(schema.products.id, product.id));
      return { ok: true as const, productId: product.id, status: needsSecondReview ? ("pending" as const) : ("live" as const), reasons };
    });
  } catch (e) {
    const msg = String((e as { cause?: { message?: string } }).cause?.message ?? (e as Error).message);
    if (/products_barcode_key/.test(msg)) return { ok: false, errors: ["That barcode already belongs to another product."] };
    throw e;
  }
  if (result.ok) {
    await audit(result.status === "live" ? "catalogue.version_published" : "catalogue.version_proposed", {
      actorId: session.userId,
      target: `product:${result.productId}`,
      metadata: { reasons: result.reasons, source: opts.source ?? "nutrilens" },
    });
    // H15: a new live version of a product people saved or ate is re-checked for them now.
    if (result.status === "live" && opts.productId) await queueProductReassess(result.productId, `${result.productId}:${Date.now()}`);
  }
  return result;
}

/** Makes a version live: supersedes the old one and updates the product's denormalised fields. */
async function publish(tx: Tx, product: ProductRow, v: Version, categoryName: string) {
  if (product.currentVersionId) {
    await tx.update(schema.productVersions).set({ status: "superseded" }).where(eq(schema.productVersions.id, product.currentVersionId));
  }
  const status = v.verifies ? "verified" : product.status === "pending" || product.status === "rejected" ? "unverified" : product.status;
  await tx
    .update(schema.products)
    .set({
      currentVersionId: v.id,
      categoryId: v.categoryId,
      searchText: searchTextFor(v.name, v.brand, categoryName),
      status,
      updatedAt: new Date(),
      // A staff-verified version was checked against the pack, allergen statements included
      // (fix plan P0-07, P0-08, P1-10).
      ...(v.verifies ? { allergensReviewed: true, lastCheckedAt: new Date() } : {}),
    })
    .where(eq(schema.products.id, product.id));
}

export type ReviewResult = { ok: true; productId: string } | { ok: false; error: string };

/** Second reviewer approves (A2). Self-approval is refused here and by the database. */
export async function approveVersion(session: Session, versionId: string, note: string): Promise<ReviewResult> {
  if (!isStaff(session)) return { ok: false, error: "Staff only." };
  if (!/^[0-9a-f-]{36}$/i.test(versionId)) return { ok: false, error: "Not found." };
  const db = await getDb();
  // Conflict of interest (S2): whoever submitted a product can't be one of its approvers.
  const [own] = await withStaff(db, session.userId, async (tx) => {
    const [v] = await tx.select({ productId: schema.productVersions.productId }).from(schema.productVersions).where(eq(schema.productVersions.id, versionId)).limit(1);
    if (!v) return [];
    return tx
      .select({ id: schema.submissions.id })
      .from(schema.submissions)
      .where(and(eq(schema.submissions.productId, v.productId), eq(schema.submissions.userId, session.userId)))
      .limit(1);
  });
  if (own) return { ok: false, error: "You submitted this product, so you can't approve it." };
  const r = await db.transaction(async (tx): Promise<ReviewResult> => {
    const [v] = await tx.select().from(schema.productVersions).where(eq(schema.productVersions.id, versionId)).limit(1);
    if (!v || v.status !== "pending") return { ok: false, error: "This change isn't waiting for approval any more." };
    if (v.createdBy === session.userId) return { ok: false, error: "You made this change, so another reviewer has to approve it." };
    const [p] = await tx.select().from(schema.products).where(eq(schema.products.id, v.productId)).limit(1);
    if (!p || p.mergedIntoId) return { ok: false, error: "The product no longer exists." };
    if ((p.currentVersionId ?? null) !== (v.baseVersionId ?? null))
      return { ok: false, error: "The product changed after this edit was made. Reject it and make the change again." };
    const [cat] = await tx.select().from(schema.categories).where(eq(schema.categories.id, v.categoryId)).limit(1);
    await tx
      .update(schema.productVersions)
      .set({ status: "live", approvedBy: session.userId, reviewedAt: new Date(), reviewNote: note.slice(0, 500) || null })
      .where(eq(schema.productVersions.id, v.id));
    await publish(tx, p, { ...v, status: "live" }, cat?.name ?? "");
    return { ok: true, productId: p.id };
  });
  if (r.ok) {
    await audit("catalogue.version_approved", { actorId: session.userId, target: `product_version:${versionId}`, metadata: { productId: r.productId } });
    await queueProductReassess(r.productId, versionId);
  }
  return r;
}

export async function rejectVersion(session: Session, versionId: string, reason: string): Promise<ReviewResult> {
  if (!isStaff(session)) return { ok: false, error: "Staff only." };
  if (!/^[0-9a-f-]{36}$/i.test(versionId)) return { ok: false, error: "Not found." };
  if (reason.trim().length < 3) return { ok: false, error: "Give a reason for rejecting." };
  const db = await getDb();
  const r = await db.transaction(async (tx): Promise<ReviewResult> => {
    const [v] = await tx.select().from(schema.productVersions).where(eq(schema.productVersions.id, versionId)).limit(1);
    if (!v || v.status !== "pending") return { ok: false, error: "This change isn't waiting for approval any more." };
    await tx
      .update(schema.productVersions)
      .set({ status: "rejected", approvedBy: session.userId, reviewedAt: new Date(), reviewNote: reason.slice(0, 500) })
      .where(eq(schema.productVersions.id, v.id));
    // A brand-new product whose first version is rejected never becomes visible.
    await tx
      .update(schema.products)
      .set({ status: "rejected", updatedAt: new Date() })
      .where(and(eq(schema.products.id, v.productId), isNull(schema.products.currentVersionId)));
    return { ok: true, productId: v.productId };
  });
  if (r.ok) await audit("catalogue.version_rejected", { actorId: session.userId, target: `product_version:${versionId}` });
  return r;
}

/** Merge duplicates (A3, admin only): `from` redirects to `into` from now on. */
export async function mergeProducts(session: Session, fromId: string, intoId: string): Promise<ReviewResult> {
  if (session.role !== "admin") return { ok: false, error: "Only admins can merge products." };
  if (fromId === intoId) return { ok: false, error: "Choose a different product to merge into." };
  const db = await getDb();
  const r = await db.transaction(async (tx): Promise<ReviewResult> => {
    const rows = await tx.select().from(schema.products).where(inArray(schema.products.id, [fromId, intoId]));
    const from = rows.find((x) => x.id === fromId);
    const into = rows.find((x) => x.id === intoId);
    if (!from || !into) return { ok: false, error: "Product not found." };
    if (from.mergedIntoId || into.mergedIntoId) return { ok: false, error: "One of these products was already merged." };
    if (!into.currentVersionId || into.status === "rejected") return { ok: false, error: "Merge into a live product." };
    await tx.update(schema.products).set({ mergedIntoId: into.id, updatedAt: new Date() }).where(eq(schema.products.id, from.id));
    // Keep the barcode working: move it to the surviving product if that has none.
    if (from.barcode && !into.barcode) {
      const code = from.barcode;
      await tx.update(schema.products).set({ barcode: null }).where(eq(schema.products.id, from.id));
      await tx.update(schema.products).set({ barcode: code }).where(eq(schema.products.id, into.id));
    }
    // F-05: saved items and partner offers follow the product, so saved lists and nightly safety
    // alerts keep covering it. saved_products has forced row-level security: act as the system.
    await tx.execute(sql`SELECT set_config('app.system', 'on', true)`);
    await tx.execute(sql`
      INSERT INTO saved_products (user_id, product_id, created_at)
      SELECT user_id, ${into.id}, created_at FROM saved_products WHERE product_id = ${from.id}
      ON CONFLICT (user_id, product_id) DO NOTHING`);
    await tx.delete(schema.savedProducts).where(eq(schema.savedProducts.productId, from.id));
    // One offer per partner and product: move those that don't clash; retire the rest
    // (kept, not deleted, because click counts refer to them).
    await tx.execute(sql`
      UPDATE offers o SET product_id = ${into.id}, updated_at = now()
      WHERE o.product_id = ${from.id}
        AND NOT EXISTS (SELECT 1 FROM offers t WHERE t.product_id = ${into.id} AND t.partner_id = o.partner_id)`);
    await tx.update(schema.offers).set({ active: false, updatedAt: new Date() }).where(eq(schema.offers.productId, from.id));
    return { ok: true, productId: into.id };
  });
  if (r.ok) await audit("catalogue.merged", { actorId: session.userId, target: `product:${fromId}`, metadata: { into: intoId } });
  return r;
}

export async function createCategory(session: Session, input: { id: string; name: string; kind: string }): Promise<{ ok: boolean; error?: string }> {
  if (session.role !== "admin") return { ok: false, error: "Only admins can add categories." };
  const id = input.id.trim().toLowerCase();
  const name = input.name.trim().replace(/\s+/g, " ");
  if (!/^[a-z0-9-]{2,60}$/.test(id)) return { ok: false, error: "Id: 2–60 lower-case letters, digits or dashes." };
  if (name.length < 2 || name.length > 80) return { ok: false, error: "Name: 2–80 characters." };
  if (input.kind !== "food" && input.kind !== "drink") return { ok: false, error: "Choose food or drink." };
  const db = await getDb();
  const rows = await db.insert(schema.categories).values({ id, name, kind: input.kind }).onConflictDoNothing().returning();
  if (!rows.length) return { ok: false, error: "A category with that id already exists." };
  await audit("catalogue.category_created", { actorId: session.userId, target: `category:${id}` });
  return { ok: true };
}

// ---------------------------------------------------------------- staff reads

export async function adminListProducts(q: string, limit = 50) {
  const db = await getDb();
  const term = q.trim().toLowerCase().slice(0, 80);
  const latest = sql`coalesce(${schema.products.currentVersionId}, (SELECT id FROM product_versions pv WHERE pv.product_id = ${schema.products.id} ORDER BY version_no DESC LIMIT 1))`;
  const rows = await db
    .select({ p: schema.products, v: schema.productVersions })
    .from(schema.products)
    .innerJoin(schema.productVersions, sql`${schema.productVersions.id} = ${latest}`)
    .where(
      term
        ? sql`(${schema.products.id} ILIKE ${`%${term}%`} OR ${schema.productVersions.name} ILIKE ${`%${term}%`} OR ${schema.productVersions.brand} ILIKE ${`%${term}%`} OR ${schema.products.barcode} = ${term})`
        : undefined,
    )
    .orderBy(desc(schema.products.updatedAt))
    .limit(limit);
  return rows;
}

export async function adminGetProduct(id: string) {
  if (!/^[a-zA-Z0-9-]{2,80}$/.test(id)) return null;
  const db = await getDb();
  const [p] = await db.select().from(schema.products).where(eq(schema.products.id, id)).limit(1);
  if (!p) return null;
  const versions = await db
    .select()
    .from(schema.productVersions)
    .where(eq(schema.productVersions.productId, id))
    .orderBy(desc(schema.productVersions.versionNo));
  return { product: p, versions, live: versions.find((v) => v.id === p.currentVersionId) ?? null, pending: versions.find((v) => v.status === "pending") ?? null };
}

export async function listPending(limit = 50) {
  const db = await getDb();
  return db
    .select({ v: schema.productVersions, by: schema.users.email })
    .from(schema.productVersions)
    .leftJoin(schema.users, eq(schema.users.id, schema.productVersions.createdBy))
    .where(eq(schema.productVersions.status, "pending"))
    .orderBy(schema.productVersions.createdAt)
    .limit(limit);
}

export async function catalogueStats() {
  const db = await getDb();
  const byStatus = await db
    .select({ status: schema.products.status, n: count() })
    .from(schema.products)
    .where(isNull(schema.products.mergedIntoId))
    .groupBy(schema.products.status);
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
  const lookups = await db
    .select({ outcome: schema.lookupStats.outcome, n: sql<number>`sum(${schema.lookupStats.count})` })
    .from(schema.lookupStats)
    .where(gte(schema.lookupStats.day, since))
    .groupBy(schema.lookupStats.outcome);
  const misses = await db.select().from(schema.lookupMisses).orderBy(desc(schema.lookupMisses.count), desc(schema.lookupMisses.lastAt)).limit(10);
  const get = (o: string) => Number(lookups.find((l) => l.outcome === o)?.n ?? 0);
  const found = get("hit") + get("off_hit");
  const total = found + get("miss");
  return {
    byStatus: Object.fromEntries(byStatus.map((r) => [r.status, Number(r.n)])) as Record<string, number>,
    lookups: { hit: get("hit"), offHit: get("off_hit"), miss: get("miss"), invalid: get("invalid"), notFoundRate: total ? get("miss") / total : null },
    topMisses: misses,
  };
}
