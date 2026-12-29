import "server-only";
import { randomBytes } from "node:crypto";
import { and, count, desc, eq, gte, inArray, isNull, or, schema, sql, withStaff, type Db, type Tx } from "@nutrilens/db";
import { ALCOHOL } from "./categorise";
import { EXTRA_FIELDS, extraLabel, factFields, fieldsFromVersion, parseProductInput, prepare, productSlug, secondReviewReasons, type ProductInput } from "@/lib/product-form";
import { hasNigerianBarcode, isNafdacNumber } from "@nutrilens/rules";
import { brandFromName, isTypicalRecipe } from "@/lib/catalogue-quality";
import { searchTextFor, toProduct } from "./catalogue";
import { catalogueTrust, countRowFor, loadLiveRows } from "./catalogue-counts";
import { applyRemoval, listRemoved, restoreByIds } from "./removed-products";
import { getActiveRules } from "./rules-store";
import { config } from "./config";
import { getDb } from "./db";
import { audit } from "./ops";
import type { Session } from "./session";

/**
 * Catalogue editor (A3) with the four-eyes rule (A2). Staff only: every function takes the
 * staff Session (callers use requireStaff()). Every save creates a new immutable version;
 * the database refuses edits to old versions and self-approval (migration 0003).
 */

type Version = typeof schema.productVersions.$inferSelect;
/** A product version as staff pages show it (version diff, F4). */
export type VersionRow = Version;
type ProductRow = typeof schema.products.$inferSelect;

export type ProposeResult =
  | { ok: true; productId: string; status: "live" | "pending"; reasons: string[]; selfApproved?: boolean }
  | { ok: false; errors: string[] };

/** Safety alerts (H15) for people who saved or recently ate this product. Lazy import: no module cycle. */
async function queueProductReassess(productId: string, key: string) {
  await (await import("./reassess")).queueReassess({ reason: "product", productIds: [productId], key: `product:${key}` });
}

function isStaff(s: Session) {
  return s.role === "admin" || s.role === "reviewer";
}

/**
 * F1 (pending issues after Retest 4): an admin may approve their own change, with a reason,
 * when the four-eyes rule is switched off (REQUIRE_SECOND_REVIEW=0) for a solo team.
 */
export function canSelfApprove(s: Pick<Session, "role">): boolean {
  return s.role === "admin" && !config.requireSecondReview;
}

/** Least characters of a self-approval reason (the database checks it too, migration 0019). */
export const MIN_SELF_APPROVE_REASON = 5;

function selfApproveProblem(s: Session, reason: string): string | null {
  if (!canSelfApprove(s))
    return s.role === "admin"
      ? "Another reviewer has to approve this change. A solo team can switch the rule off with REQUIRE_SECOND_REVIEW=0."
      : "Another reviewer has to approve this change. Only an admin can approve their own change.";
  if (reason.trim().length < MIN_SELF_APPROVE_REASON) return "Say why you are approving your own change (at least 5 characters).";
  return null;
}

/**
 * What still stands between a record and "Checked against pack" (live check 2026-12-10: Coca-Cola
 * 5449000664686, Indomie Cup and Milo from Open Food Facts were marked as checked while their
 * pages still said "Unit assumed", and the mark alone removed "may not be the Nigerian recipe").
 * - A drink whose label is per 100 g has a unit nobody confirmed: the pack says which it is.
 * - A record imported from Open Food Facts needs its own proof of the Nigerian product: a 615
 *   barcode, a NAFDAC number from the pack, or the reviewer's "sold in Nigeria" confirmation.
 */
export function packCheckProblems(o: {
  source: string;
  barcode: string | null;
  nafdac: string | null;
  originConfirmed: boolean;
  unitGuessed: boolean;
}): string[] {
  const out: string[] = [];
  if (o.unitGuessed)
    out.push("Confirm the unit from the pack first: this is a drink with values per 100 g. Set the label to per 100 ml (or per serving), or the product to a food.");
  if (o.source === "off" && !hasNigerianBarcode(o.barcode) && !isNafdacNumber(o.nafdac) && !o.originConfirmed)
    out.push(
      "This record came from Open Food Facts and has no proof it is the product sold in Nigeria. Enter the NAFDAC number from the pack, or tick “sold in Nigeria” after checking a pack bought here.",
    );
  return out;
}

async function liveVersion(db: Db | Tx, p: ProductRow): Promise<Version | null> {
  if (!p.currentVersionId) return null;
  const [v] = await db.select().from(schema.productVersions).where(eq(schema.productVersions.id, p.currentVersionId)).limit(1);
  return v ?? null;
}

const EDITABLE_EXTRA: ReadonlySet<string> = new Set<string>(["sodium_mg", ...EXTRA_FIELDS.map(([, key]) => key)]);

/** The live version's per-100 values the editor has no field for (vitamins, minerals). */
function carriedExtra(live: Version | null): Record<string, number | null> {
  return Object.fromEntries(Object.entries(live?.extra ?? {}).filter(([k]) => !EDITABLE_EXTRA.has(k)));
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
  opts: {
    productId?: string;
    baseVersionId?: string | null;
    source?: "nutrilens" | "import" | "submission";
    /** F1: publish now, approved by the author, with this reason (admins, REQUIRE_SECOND_REVIEW off). */
    selfApproveReason?: string;
  } = {},
): Promise<ProposeResult> {
  if (!isStaff(session)) return { ok: false, errors: ["Staff only."] };
  const selfReason = opts.selfApproveReason?.trim() ?? "";
  if (selfReason) {
    const problem = selfApproveProblem(session, selfReason);
    if (problem) return { ok: false, errors: [problem] };
  }
  const db = await getDb();
  const rules = await getActiveRules();
  const prep = prepare(input);
  const [cat] = await db.select().from(schema.categories).where(eq(schema.categories.id, input.categoryId)).limit(1);
  if (!cat) return { ok: false, errors: ["That category doesn't exist."] };
  if (cat.id === ALCOHOL) return { ok: false, errors: ["NutriLens is about health and nutrition, so alcoholic drinks aren't kept in the catalogue."] };
  // Plausibility (D2): implausible panels can be saved as drafts, never published as verified.
  if (input.verify && prep.normalised.problems.length)
    return { ok: false, errors: ["Fix the flagged nutrition values before marking this verified:", ...prep.normalised.problems] };
  if (input.verify && prep.completeness < 5) return { ok: false, errors: ["A verified product needs at least 5 of the 6 completeness fields."] };

  let result: ProposeResult;
  try {
    result = await db.transaction(async (tx) => {
      let product: ProductRow;
      let live: Version | null = null;
      let archived: ProductRow | null = null;
      if (!opts.productId) {
        if (input.barcode) {
          const [dupe] = await tx
            .select()
            .from(schema.products)
            .where(and(eq(schema.products.barcode, input.barcode), isNull(schema.products.mergedIntoId)))
            .limit(1);
          if (dupe && dupe.status !== "rejected") return { ok: false as const, errors: [`Barcode ${input.barcode} already belongs to product ${dupe.id}. Edit that one instead.`] };
          // An archived product with this barcode (taken out of the library): the reviewed
          // record becomes its next version and brings it back, instead of being refused.
          if (dupe) archived = dupe;
        }
        // From here on it is NutriLens's own record, not the outside one that was archived.
        if (archived) [product] = (await tx.update(schema.products).set({ source: "nutrilens" }).where(eq(schema.products.id, archived.id)).returning()) as [ProductRow];
        else {
          const id = productSlug(input.brand, input.name, randomBytes(4).toString("hex"));
          [product] = (await tx
            .insert(schema.products)
            .values({ id, barcode: input.barcode, status: "pending", source: "nutrilens", categoryId: input.categoryId, searchText: "" })
            .returning()) as [ProductRow];
        }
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
      if (input.verify) {
        const problems = packCheckProblems({
          source: product.source,
          barcode: input.barcode ?? product.barcode,
          nafdac: input.facts ? input.facts.nafdac : product.nafdac,
          originConfirmed: input.facts ? input.facts.originConfirmed : product.originConfirmed,
          unitGuessed: prep.normalised.unitGuessed,
        });
        if (problems.length) return { ok: false as const, errors: ["Open Fix: this record can't be marked as checked against the pack yet.", ...problems] };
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
      // F1: self-approved now, in the open (the version says so and keeps the reason).
      const selfApproved = needsSecondReview && !!selfReason;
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
          status: needsSecondReview && !selfApproved ? "pending" : "live",
          needsSecondReview,
          source: opts.source ?? "nutrilens",
          createdBy: session.userId,
          ...(selfApproved ? { approvedBy: session.userId, reviewedAt: new Date(), reviewNote: `Self-approved: ${selfReason.slice(0, 480)}`, selfApproved: true } : {}),
          // An edit that leaves a "usual recipe" list as it was doesn't make it this pack's list.
          ...(!selfApproved && !input.verify && live && isTypicalRecipe(live.reviewNote) && live.ingredientsText.trim() === input.ingredientsText.trim() ? { reviewNote: live.reviewNote } : {}),
          ...versionValues(input, prep),
          // Vitamins and minerals from an import have no field in the editor: an edit keeps them.
          extra: { ...carriedExtra(live), ...prep.normalised.extra },
        })
        .returning();
      if (!needsSecondReview || selfApproved) await publish(tx, product, v!, cat.name);
      // Product facts (NAFDAC number, maker, marks, allergens reviewed): staff-entered, audited.
      if (input.facts)
        await tx
          .update(schema.products)
          .set({
            nafdac: input.facts.nafdac,
            manufacturer: input.facts.manufacturer,
            madeIn: input.facts.madeIn,
            description: input.facts.description,
            certifications: input.facts.certifications,
            allergensReviewed: input.facts.allergensReviewed,
            originConfirmed: input.facts.originConfirmed,
            ...(input.facts.nafdac ? { countries: sql`(SELECT jsonb_agg(DISTINCT x) FROM jsonb_array_elements_text(${schema.products.countries} || '["nigeria"]'::jsonb) x)` } : {}),
          })
          .where(eq(schema.products.id, product.id));
      return { ok: true as const, productId: product.id, status: needsSecondReview && !selfApproved ? ("pending" as const) : ("live" as const), reasons, selfApproved };
    });
  } catch (e) {
    const msg = String((e as { cause?: { message?: string } }).cause?.message ?? (e as Error).message);
    if (/products_barcode_key/.test(msg)) return { ok: false, errors: ["That barcode already belongs to another product."] };
    throw e;
  }
  if (result.ok) {
    await audit(result.selfApproved ? "catalogue.version_self_approved" : result.status === "live" ? "catalogue.version_published" : "catalogue.version_proposed", {
      actorId: session.userId,
      target: `product:${result.productId}`,
      metadata: { reasons: result.reasons, source: opts.source ?? "nutrilens", ...(result.selfApproved ? { selfApproved: true, reason: selfReason.slice(0, 480) } : {}) },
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
  // Back from the archive: its barcode is no longer one to turn away.
  if (product.status === "rejected") await tx.delete(schema.removedProducts).where(eq(schema.removedProducts.productId, product.id));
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
  // F1: approving your own change is allowed only openly, with a reason (canSelfApprove).
  const [mine] = await db
    .select({ by: schema.productVersions.createdBy })
    .from(schema.productVersions)
    .where(eq(schema.productVersions.id, versionId))
    .limit(1);
  const self = !!mine && mine.by === session.userId;
  if (self) {
    const problem = selfApproveProblem(session, note);
    if (problem) return { ok: false, error: `You made this change. ${problem}` };
  }
  // Conflict of interest (S2): whoever submitted a product can't be one of its approvers
  // (unless they approve it openly as above).
  const [own] = self ? [] : await withStaff(db, session.userId, async (tx) => {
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
    if (v.createdBy === session.userId && !self) return { ok: false, error: "You made this change, so another reviewer has to approve it." };
    const [p] = await tx.select().from(schema.products).where(eq(schema.products.id, v.productId)).limit(1);
    if (!p || p.mergedIntoId) return { ok: false, error: "The product no longer exists." };
    if ((p.currentVersionId ?? null) !== (v.baseVersionId ?? null))
      return { ok: false, error: "The product changed after this edit was made. Reject it and make the change again." };
    const [cat] = await tx.select().from(schema.categories).where(eq(schema.categories.id, v.categoryId)).limit(1);
    await tx
      .update(schema.productVersions)
      .set(
        self
          ? { status: "live", approvedBy: session.userId, reviewedAt: new Date(), reviewNote: `Self-approved: ${note.trim().slice(0, 480)}`, selfApproved: true }
          : { status: "live", approvedBy: session.userId, reviewedAt: new Date(), reviewNote: note.slice(0, 500) || null },
      )
      .where(eq(schema.productVersions.id, v.id));
    await publish(tx, p, { ...v, status: "live" }, cat?.name ?? "");
    return { ok: true, productId: p.id };
  });
  if (r.ok) {
    await audit(self ? "catalogue.version_self_approved" : "catalogue.version_approved", {
      actorId: session.userId,
      target: `product_version:${versionId}`,
      metadata: { productId: r.productId, ...(self ? { selfApproved: true, reason: note.trim().slice(0, 480) } : {}) },
    });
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

/**
 * Products list filters (admin audit 2026-11-28, item 3). The first four use the definitions in
 * catalogue-counts.ts, so a filter shows exactly the products its figure counts.
 */
export const PRODUCT_FILTERS = {
  live: "In the catalogue",
  verified: "Checked against the pack",
  unverified: "Not yet checked",
  under_review: "Data under review",
  pending: "New, awaiting review",
  rejected: "Rejected",
  all: "All",
} as const;
export type ProductFilter = keyof typeof PRODUCT_FILTERS;

export function parseProductFilter(v: unknown): ProductFilter {
  return typeof v === "string" && Object.hasOwn(PRODUCT_FILTERS, v) ? (v as ProductFilter) : "live";
}

/** Products for the staff list: live ones by default (not rejected), newest change first. */
export async function adminListProductsFiltered(q: string, filter: ProductFilter, limit = 50): Promise<{ rows: { p: ProductRow; v: Version }[]; total: number }> {
  if (filter === "all") {
    const rows = await adminListProducts(q, limit);
    return { rows, total: rows.length };
  }
  const db = await getDb();
  const term = q.trim().toLowerCase().slice(0, 80);
  if (filter === "pending" || filter === "rejected") {
    const latest = sql`coalesce(${schema.products.currentVersionId}, (SELECT id FROM product_versions pv WHERE pv.product_id = ${schema.products.id} ORDER BY version_no DESC LIMIT 1))`;
    const where = and(
      eq(schema.products.status, filter),
      isNull(schema.products.mergedIntoId),
      config.showDemo ? undefined : eq(schema.products.isDemo, false),
      term
        ? sql`(${schema.products.id} ILIKE ${`%${term}%`} OR ${schema.productVersions.name} ILIKE ${`%${term}%`} OR ${schema.productVersions.brand} ILIKE ${`%${term}%`} OR ${schema.products.barcode} = ${term})`
        : undefined,
    );
    const rows = await db
      .select({ p: schema.products, v: schema.productVersions })
      .from(schema.products)
      .innerJoin(schema.productVersions, sql`${schema.productVersions.id} = ${latest}`)
      .where(where)
      .orderBy(desc(schema.products.updatedAt))
      .limit(limit);
    const [n] = await db
      .select({ n: count() })
      .from(schema.products)
      .innerJoin(schema.productVersions, sql`${schema.productVersions.id} = ${latest}`)
      .where(where);
    return { rows, total: Number(n?.n ?? 0) };
  }
  const live = await loadLiveRows(db, config.showDemo);
  const matches = live.filter((row) => {
    const { p, v } = row;
    if (term && !(p.id.toLowerCase().includes(term) || v.name.toLowerCase().includes(term) || v.brand.toLowerCase().includes(term) || p.barcode === term)) return false;
    if (filter === "live") return true;
    // The same rule as the "Data under review" figure.
    if (filter === "under_review") return countRowFor(row, toProduct(row)).underReview;
    const checked = catalogueTrust({ status: p.status, source: p.source, reviewNote: v.reviewNote }) === "pack_checked";
    return filter === "verified" ? checked : !checked;
  });
  matches.sort((a, b) => b.p.updatedAt.getTime() - a.p.updatedAt.getTime());
  return { rows: matches.slice(0, limit).map(({ p, v }) => ({ p, v })), total: matches.length };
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

// ---------------------------------------------------------------- publish and verify (pending issues after Retest 4, F2 to F5)

export type PhotoRef = { id: string; slot: string; width: number; height: number };

/**
 * Label photos sent in for these products (Add a product submissions, by product or barcode),
 * for the pack check (F2, F3). Photos a reviewer removed are left out. Staff only.
 */
export async function productPhotos(session: Session, products: readonly { id: string; barcode: string | null }[]): Promise<Map<string, PhotoRef[]>> {
  const out = new Map<string, PhotoRef[]>();
  if (!isStaff(session) || !products.length) return out;
  const ids = products.map((p) => p.id);
  const barcodes = products.map((p) => p.barcode).filter((b): b is string => !!b);
  const db = await getDb();
  const rows = await withStaff(db, session.userId, (tx) =>
    tx
      .select({ photo: schema.photos, productId: schema.submissions.productId, barcode: schema.submissions.barcode })
      .from(schema.photos)
      .innerJoin(schema.submissions, eq(schema.submissions.id, schema.photos.submissionId))
      .where(
        and(
          sql`${schema.photos.moderation} <> 'removed'`,
          barcodes.length ? or(inArray(schema.submissions.productId, ids), inArray(schema.submissions.barcode, barcodes)) : inArray(schema.submissions.productId, ids),
        ),
      )
      .orderBy(desc(schema.photos.createdAt))
      .limit(500),
  );
  for (const p of products) {
    const mine = rows.filter((r) => r.productId === p.id || (!!p.barcode && r.barcode === p.barcode));
    if (mine.length) out.set(p.id, mine.map((r) => ({ id: r.photo.id, slot: r.photo.slot, width: r.photo.width, height: r.photo.height })));
  }
  return out;
}

export interface VerifyItem {
  id: string;
  barcode: string | null;
  name: string;
  brand: string;
  categoryId: string;
  trust: "community" | "auto_checked";
  ingredientsText: string;
  mayContain: string;
  nutr: { energy_kcal: number | null; fat_g: number | null; saturates_g: number | null; sugars_g: number | null; salt_g: number | null };
  completeness: number;
  demand: number;
  restored: boolean;
  pending: boolean;
  /** What the re-verification script found (scripts/ops/reverify-products.ts), for this version. */
  recheck: { severity: "high" | "medium"; findings: schema.RecheckFinding[]; reportDate: string } | null;
}

const RECHECK_RANK = { high: 0, medium: 1 } as const;

/**
 * The verification queue (F3): Community data and Auto-checked products. Products the
 * re-verification script flagged come first (high, then medium), then the most looked-up
 * (scans and opens, all time), then restored ones, then by name. `noIngredients` narrows it to
 * products with no ingredient list: the pack-check queue for restored products (A4); `flagged`
 * to the products the script flagged.
 */
export async function verificationQueue(
  opts: { noIngredients?: boolean; flagged?: boolean; q?: string; limit?: number; offset?: number } = {},
): Promise<{ items: VerifyItem[]; total: number; flaggedTotal: number }> {
  const db = await getDb();
  // The live products and trust rule every admin page counts with (catalogue-counts.ts): with no
  // filter, `total` is the "not yet checked against a pack" figure.
  const rows = await loadLiveRows(db, config.showDemo);
  const demandRows = await db
    .select({ id: schema.productDemand.productId, n: sql<number>`sum(${schema.productDemand.count})::int` })
    .from(schema.productDemand)
    .groupBy(schema.productDemand.productId);
  const demand = new Map(demandRows.map((r) => [r.id, Number(r.n)]));
  const restored = new Set((await db.select({ id: schema.restoredProducts.productId }).from(schema.restoredProducts)).map((r) => r.id));
  const pending = new Set(
    (await db.select({ id: schema.productVersions.productId }).from(schema.productVersions).where(eq(schema.productVersions.status, "pending"))).map((r) => r.id),
  );
  // Open flags only: a dismissed one, or one about an older version (since fixed), is done.
  const rechecks = new Map(
    (await db.select().from(schema.productRechecks).where(isNull(schema.productRechecks.dismissedAt))).map((r) => [r.productId, r]),
  );
  const term = (opts.q ?? "").trim().toLowerCase();
  const items: VerifyItem[] = [];
  let flaggedTotal = 0;
  for (const { p, v } of rows) {
    const trust = catalogueTrust({ status: p.status, source: p.source, reviewNote: v.reviewNote });
    if (trust === "pack_checked") continue;
    const rc = rechecks.get(p.id);
    const recheck = rc && rc.versionId === v.id ? { severity: rc.severity, findings: rc.findings, reportDate: rc.reportDate } : null;
    if (recheck) flaggedTotal++;
    if (opts.flagged && !recheck) continue;
    if (opts.noIngredients && v.ingredientsText.trim()) continue;
    if (term && !`${v.name} ${v.brand} ${p.barcode ?? ""} ${p.id}`.toLowerCase().includes(term)) continue;
    items.push({
      id: p.id,
      barcode: p.barcode,
      name: v.name,
      // The brand shoppers see: the name decides (Aquarina and Bigi are stored under Coca-Cola).
      brand: brandFromName(v.name) ?? v.brand,
      categoryId: v.categoryId,
      trust,
      ingredientsText: v.ingredientsText,
      mayContain: v.mayContain,
      nutr: { energy_kcal: v.energyKcal, fat_g: v.fatG, saturates_g: v.saturatesG, sugars_g: v.sugarsG, salt_g: v.saltG },
      completeness: v.completeness,
      demand: demand.get(p.id) ?? 0,
      restored: restored.has(p.id),
      pending: pending.has(p.id),
      recheck,
    });
  }
  const rank = (i: VerifyItem) => (i.recheck ? RECHECK_RANK[i.recheck.severity] : 2);
  items.sort((a, b) => rank(a) - rank(b) || b.demand - a.demand || Number(b.restored) - Number(a.restored) || a.name.localeCompare(b.name));
  const offset = Math.max(0, opts.offset ?? 0);
  return { items: items.slice(offset, offset + Math.min(Math.max(opts.limit ?? 25, 1), 100)), total: items.length, flaggedTotal };
}

/**
 * "Dismiss" a re-verification flag: staff checked and the record is right (the source was the
 * one that was wrong). The product stays in the queue as before, just without the flag.
 */
export async function dismissRecheck(session: Session, productId: string, note: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isStaff(session)) return { ok: false, error: "Staff only." };
  const why = note.trim().slice(0, 300);
  if (why.length < 3) return { ok: false, error: "Say why the record is right (at least 3 characters)." };
  const db = await getDb();
  const done = await db
    .update(schema.productRechecks)
    .set({ dismissedAt: new Date(), dismissedBy: session.userId, dismissNote: why })
    .where(and(eq(schema.productRechecks.productId, productId), isNull(schema.productRechecks.dismissedAt)))
    .returning({ id: schema.productRechecks.productId });
  if (!done.length) return { ok: false, error: "That flag is already dealt with." };
  await audit("catalogue.recheck_dismissed", { actorId: session.userId, target: `product:${productId}`, metadata: { note: why } });
  return { ok: true };
}

/**
 * "Verify" from the queue (F3): the live record, unchanged, marked as checked against the pack.
 * Goes live at once when the admin self-approves (F1), else waits for a second reviewer.
 */
export async function verifyAsIs(session: Session, productId: string, selfApproveReason = ""): Promise<ProposeResult> {
  if (!isStaff(session)) return { ok: false, errors: ["Staff only."] };
  const data = await adminGetProduct(productId);
  if (!data?.live || data.product.mergedIntoId) return { ok: false, errors: ["That product isn't live."] };
  const parsed = parseProductInput({ ...fieldsFromVersion(data.live), ...factFields(data.product), verify: "yes", factsShown: "yes" });
  if (!parsed.ok) return { ok: false, errors: ["Open Fix: the record needs changes before it can be marked as checked.", ...parsed.errors] };
  return proposeVersion(session, parsed.value, { productId, baseVersionId: data.product.currentVersionId, selfApproveReason });
}

/** "Reject" from the queue (F3): takes the product out of the catalogue, with the reviewer's reason. */
export async function rejectProduct(session: Session, productId: string, reason: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isStaff(session)) return { ok: false, error: "Staff only." };
  const why = reason.trim().slice(0, 300);
  if (why.length < 3) return { ok: false, error: "Give a reason for taking it out." };
  const n = await applyRemoval(await getDb(), [productId], null, { reason: `rejected: ${why}`, actorId: session.userId });
  return n ? { ok: true } : { ok: false, error: "Product not found." };
}

/** Removed products (F5). Staff only. */
export async function adminListRemoved(session: Session, q: string) {
  if (!isStaff(session)) return { total: 0, items: [] };
  return listRemoved(await getDb(), q);
}

/** Restore button (F5): admins only, as removal is a catalogue-wide decision. */
export async function restoreRemoved(session: Session, ids: readonly string[]): Promise<{ ok: true; restored: number } | { ok: false; error: string }> {
  if (session.role !== "admin") return { ok: false, error: "Only admins can restore products." };
  const restored = await restoreByIds(await getDb(), ids, session.userId);
  return restored ? { ok: true, restored } : { ok: false, error: "Nothing to restore: it may already be back." };
}

/** Pending changes (F4), oldest first, with the live version each one would replace. */
export async function pendingChanges(limit = 100) {
  const db = await getDb();
  const rows = await listPending(limit);
  const baseIds = rows.map((r) => r.v.baseVersionId).filter((x): x is string => !!x);
  const bases = baseIds.length ? await db.select().from(schema.productVersions).where(inArray(schema.productVersions.id, baseIds)) : [];
  const byId = new Map(bases.map((b) => [b.id, b]));
  return rows.map((r) => ({ version: r.v, author: r.by, live: r.v.baseVersionId ? (byId.get(r.v.baseVersionId) ?? null) : null }));
}
