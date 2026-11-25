/**
 * Files uncategorised products using categorise.ts, and moves the ones a person has reviewed
 * (CORRECTIONS). No "server-only" import: the ops script (scripts/ops/categorise.ts) uses it too.
 *
 * Filing from the name touches only UNVERIFIED products that are still "uncategorised": the
 * same products the import already files from Open Food Facts tags without staff. A reviewed
 * correction also moves a product that was verified in bulk from Open Food Facts data (nobody
 * checked its category), and it stays verified on the same terms. A product staff verified is
 * never moved here: its category is their decision and goes through the editor (four-eyes).
 *
 * Versions are immutable, so each product gets a new live version that differs only in its
 * category (and, where the category is always liquid and the import had guessed "food", in
 * food/drink and the values that follow from it). The note on the product says where the
 * category came from.
 */
import { completenessOf, normalize, normaliseLabel, parseIngredients, type ProductKind } from "@nutrilens/rules";
import { and, eq, inArray, schema, sql, type Db } from "@nutrilens/db";
import { categorise, correctionNote, CORRECTIONS, NOT_FOOD, type CategoryGuess } from "./categorise";

export const CATEGORISED_NOTE = "Category worked out from the product's name; not yet checked by NutriLens.";
const TAG_NOTE = "Category matched from Open Food Facts tags.";
const isCategoryNote = (n: string) => n === CATEGORISED_NOTE || n === TAG_NOTE || n.startsWith("Category corrected by NutriLens");

export interface CategorisePlan {
  productId: string;
  barcode: string | null;
  name: string;
  from: { kind: ProductKind };
  guess: CategoryGuess | null;
}

/** What would happen to every unverified, uncategorised live product. Reads only. */
export async function planCategories(db: Db, offTags: ReadonlyMap<string, readonly string[]> = new Map()): Promise<CategorisePlan[]> {
  const rows = await db
    .select({ id: schema.products.id, barcode: schema.products.barcode, name: schema.productVersions.name, kind: schema.productVersions.kind })
    .from(schema.products)
    .innerJoin(schema.productVersions, eq(schema.productVersions.id, schema.products.currentVersionId))
    .where(and(eq(schema.products.status, "unverified"), eq(schema.productVersions.categoryId, "uncategorised"), sql`${schema.products.mergedIntoId} IS NULL`));
  return rows.map((r) => ({ productId: r.id, barcode: r.barcode, name: r.name, from: { kind: r.kind }, guess: categorise({ name: r.name, offTags: offTags.get(r.barcode ?? ""), barcode: r.barcode }) }));
}

type Live = { p: typeof schema.products.$inferSelect; v: typeof schema.productVersions.$inferSelect };

/**
 * Makes a new live version of one product in another category. `still` is asked inside the
 * transaction: false when the product changed since the plan was made, and then nothing happens.
 */
async function refile(db: Db, productId: string, cat: { id: string; name: string }, wantKind: ProductKind | null, note: string | null, still: (row: Live) => boolean): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ p: schema.products, v: schema.productVersions })
      .from(schema.products)
      .innerJoin(schema.productVersions, eq(schema.productVersions.id, schema.products.currentVersionId))
      .where(eq(schema.products.id, productId))
      .limit(1);
    if (!row || row.p.mergedIntoId || !still(row)) return false;
    const v = row.v;
    const kind = wantKind ?? v.kind;
    // Food/drink decides the unit and the thresholds, so the label is normalised again for it.
    const n = kind === v.kind ? null : normaliseLabel({ kind, basis: v.labelBasis, servingSize: v.servingSize, ...v.label });
    const nutr = n ? n.nutr : { energy_kcal: v.energyKcal, fat_g: v.fatG, saturates_g: v.saturatesG, sugars_g: v.sugarsG, salt_g: v.saltG };
    const ingredients = v.ingredientsText ? parseIngredients(v.ingredientsText).items.map((i) => i.text) : [];
    const keep = (n ? [...n.notes, ...v.notes.filter((x) => /Open Food Facts|Foodinfo|snapshot/i.test(x))] : v.notes).filter((x) => !isCategoryNote(x));
    const [{ max }] = (await tx
      .select({ max: sql<number>`coalesce(max(${schema.productVersions.versionNo}), 0)` })
      .from(schema.productVersions)
      .where(eq(schema.productVersions.productId, productId))) as [{ max: number }];
    const [next] = await tx
      .insert(schema.productVersions)
      .values({
        productId,
        versionNo: Number(max) + 1,
        baseVersionId: v.id,
        status: "live",
        categoryId: cat.id,
        kind,
        name: v.name,
        brand: v.brand,
        packSize: v.packSize,
        ingredientsText: v.ingredientsText,
        mayContain: v.mayContain,
        labelBasis: v.labelBasis,
        servingSize: v.servingSize,
        label: v.label,
        energyKcal: nutr.energy_kcal,
        fatG: nutr.fat_g,
        saturatesG: nutr.saturates_g,
        sugarsG: nutr.sugars_g,
        saltG: nutr.salt_g,
        carbsG: n ? n.carbs_g : v.carbsG,
        proteinG: n ? n.protein_g : v.proteinG,
        fibreG: n ? n.fibre_g : v.fibreG,
        notes: [...new Set(note ? [...keep, note] : keep)],
        problems: n ? n.problems : v.problems,
        completeness: completenessOf({ name: v.name, brand: v.brand, packSize: v.packSize, ingredients, nutr, categoryId: cat.id }),
        // What made it verified (or not) is carried over unchanged: only the category moved.
        verifies: v.verifies,
        approvedBy: v.approvedBy,
        reviewedAt: v.reviewedAt,
        reviewNote: v.reviewNote,
        needsSecondReview: false,
        source: v.source,
        sourceRef: v.sourceRef,
      })
      .returning({ id: schema.productVersions.id });
    if (!next) return false;
    await tx.update(schema.productVersions).set({ status: "superseded" }).where(eq(schema.productVersions.id, v.id));
    await tx
      .update(schema.products)
      .set({ currentVersionId: next.id, categoryId: cat.id, searchText: normalize(`${v.name} ${v.brand} ${cat.name}`).slice(0, 500), updatedAt: new Date() })
      .where(eq(schema.products.id, productId));
    return true;
  });
}

/**
 * Files the products of a plan that got a category. Skips any whose category doesn't exist in
 * this database, and any that changed since the plan was made. Returns the ids it filed.
 */
export async function applyCategories(db: Db, plan: readonly CategorisePlan[]): Promise<string[]> {
  const wanted = plan.filter((p): p is CategorisePlan & { guess: Extract<CategoryGuess, { categoryId: string }> } => !!p.guess && p.guess.categoryId !== null);
  if (!wanted.length) return [];
  const cats = new Map((await db.select().from(schema.categories).where(inArray(schema.categories.id, [...new Set(wanted.map((p) => p.guess.categoryId))]))).map((c) => [c.id, c]));
  const done: string[] = [];
  for (const p of wanted) {
    const cat = cats.get(p.guess.categoryId);
    if (!cat) continue;
    const note = p.guess.basis === "review" ? correctionNote(CORRECTIONS.get(p.barcode ?? "")?.why ?? "reviewed") : CATEGORISED_NOTE;
    // Changed meanwhile (staff edited or verified it): theirs stands.
    if (await refile(db, p.productId, cat, p.guess.kind, note, (row) => row.p.status === "unverified" && row.v.categoryId === "uncategorised")) done.push(p.productId);
  }
  return done;
}

export interface CorrectionPlan {
  productId: string;
  name: string;
  verified: boolean;
  from: string;
  /** "uncategorised" when the correction says the product isn't filed. */
  to: string;
  why: string;
  /** Set when it won't be moved, with the reason. */
  blocked?: string;
}

/** Staff verified it (not the bulk script): their category stands. */
const staffVerified = (row: { status: string; reviewNote: string | null }) => row.status === "verified" && !row.reviewNote?.startsWith("Bulk-verified");

/** Live products that a reviewed correction (CORRECTIONS) puts somewhere else. Reads only. */
export async function planCorrections(db: Db): Promise<CorrectionPlan[]> {
  const rows = await db
    .select({ id: schema.products.id, barcode: schema.products.barcode, status: schema.products.status, name: schema.productVersions.name, categoryId: schema.productVersions.categoryId, reviewNote: schema.productVersions.reviewNote })
    .from(schema.products)
    .innerJoin(schema.productVersions, eq(schema.productVersions.id, schema.products.currentVersionId))
    .where(and(inArray(schema.products.barcode, [...CORRECTIONS.keys()]), inArray(schema.products.status, ["verified", "unverified"]), sql`${schema.products.mergedIntoId} IS NULL`));
  const known = new Set((await db.select({ id: schema.categories.id }).from(schema.categories)).map((c) => c.id));
  const plan: CorrectionPlan[] = [];
  for (const r of rows) {
    const c = CORRECTIONS.get(r.barcode ?? "");
    if (!c) continue;
    const to = c.to ?? "uncategorised";
    if (to === r.categoryId) continue;
    const blocked = staffVerified(r) ? "verified by staff: change it in the editor" : !known.has(to) ? `no category "${to}" in this database` : undefined;
    plan.push({ productId: r.id, name: r.name, verified: r.status === "verified", from: r.categoryId, to, why: c.why, ...(blocked ? { blocked } : {}) });
  }
  return plan;
}

/** Moves the products of a correction plan that aren't blocked. Returns the ids it moved. */
export async function applyCorrections(db: Db, plan: readonly CorrectionPlan[]): Promise<string[]> {
  const wanted = plan.filter((p) => !p.blocked);
  if (!wanted.length) return [];
  const cats = new Map((await db.select().from(schema.categories).where(inArray(schema.categories.id, [...new Set(wanted.map((p) => p.to))]))).map((c) => [c.id, c]));
  const done: string[] = [];
  for (const p of wanted) {
    const cat = cats.get(p.to);
    if (!cat) continue;
    const filedNowhere = p.to === "uncategorised";
    // An "uncategorised" product keeps its food/drink; otherwise the category decides it.
    const moved = await refile(db, p.productId, cat, filedNowhere ? null : cat.kind, filedNowhere ? null : correctionNote(p.why), (row) => row.v.categoryId === p.from && !staffVerified({ status: row.p.status, reviewNote: row.v.reviewNote }));
    if (moved) done.push(p.productId);
  }
  return done;
}

/**
 * Takes the products of a plan that aren't food at all (soap, shampoo, eye drops) out of the
 * catalogue: status "rejected", so they are no longer found, shown or scored. Nothing is
 * deleted; staff can bring one back by publishing it again. Unverified products only.
 */
export async function removeNonFood(db: Db, plan: readonly CategorisePlan[]): Promise<string[]> {
  const ids = plan.filter((p) => p.guess?.categoryId === null && p.guess.reason === NOT_FOOD).map((p) => p.productId);
  if (!ids.length) return [];
  const gone = await db
    .update(schema.products)
    .set({ status: "rejected", updatedAt: new Date() })
    .where(and(inArray(schema.products.id, ids), eq(schema.products.status, "unverified")))
    .returning({ id: schema.products.id });
  return gone.map((g) => g.id);
}
