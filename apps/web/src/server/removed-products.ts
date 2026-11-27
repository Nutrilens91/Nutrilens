/**
 * Catalogue clean-up of 2026-11-26 (fix list, "remove unverified and ingredient-less products"),
 * with the rule as fixed after Retest 4 (task list A1).
 *
 * A product stays when its ingredient list names at least 3 ingredients. A staple (rice, sugar,
 * flour, oil, water, milk, milk powder, pasta, tomato paste, canned fish, a single-fat spread such
 * as ghee) is often one ingredient, correctly: it stays with any list, and with no list when its
 * nutrition panel is complete (plain water needs no panel: it has nothing to declare). Pack-checked
 * and demo products always stay, and so do products the product owner restored (A2).
 * Everything else is exported (scripts/ops/remove-products.ts) and removed.
 *
 * A removed barcode is recorded in removed_products and is never imported again from Open Food
 * Facts, Foodinfo or the seed snapshots. It returns only through Add a product, or a restore.
 *
 * No "server-only" import: the ops scripts use this module too.
 */
import { classifyWater, parseIngredients, PLAIN_WATER, type Product } from "@nutrilens/rules";
import { inArray, schema, sql, withSystem, type Db } from "@nutrilens/db";
import { isJunkName, trustLevel } from "../lib/catalogue-quality";

export const MIN_INGREDIENTS = 3;

/** Categories whose products are often a single ingredient, correctly ("Rice", "Sugar", "Water"). */
export const STAPLE_CATEGORIES: ReadonlySet<string> = new Set([
  "rice",
  "sugar",
  "cooking-oil",
  "pasta",
  "flour",
  "tomato-paste",
  "canned-fish",
  "water",
  "milk",
  "milk-powder",
]);

/** A spread that is one fat ("Pure Ghee", "Shea Butter"), not a mix such as peanut butter or margarine. */
const SINGLE_FAT = /\b(ghee|butter|shea butter|palm oil|coconut oil|vegetable oil)\b/i;
const NOT_SINGLE_FAT = /\b(peanut|groundnut|nut|nuts|hazelnut|almond|cashew|chocolate|cocoa|choco|margarine|spread|jam|honey|garlic|herb|blend|mix)\b/i;

export function isStaple(categoryId: string, name = ""): boolean {
  if (STAPLE_CATEGORIES.has(categoryId)) return true;
  return categoryId === "spreads" && SINGLE_FAT.test(name) && !NOT_SINGLE_FAT.test(name);
}

export type RemovalReason = "no_ingredients" | "too_few_ingredients";

/**
 * Words that end an ingredient's name ("wheat flour", "vegetable oil", "milk powder"). Used to
 * count ingredients when the label has no commas between them ("wheat flour cassava flour
 * vegetable oil" is 3, Retest 4 C1).
 */
const HEAD =
  /^(?:flours?|oils?|fats?|milk|water|sugars?|salt|starch(?:es)?|powders?|syrups?|extracts?|flavou?r(?:ing)?s?|colou?r(?:ing)?s?|emulsifiers?|stabil\p{L}*|thickeners?|preservatives?|acids?|gums?|lecithins?|cocoa|malt|yeast|vitamins?|minerals?|eggs?|butter|cream|whey|spices?|seasonings?|pepper|onions?|garlic|tomato(?:es)?|rice|maize|corn|wheat|soya|soy|peanuts?|groundnuts?|chicken|beef|fish|glucose|dextrose|maltodextrin|lactose|caramel|honey|vinegar|juices?|concentrates?|pulp|puree|paste|msg|glutamate|caffeine|sweeteners?|aspartame|acesulfame|sucralose|antioxidants?|bicarbonate|cassava|semolina|oats|barley|sorghum|millet|beans?|cheese|e\d{3,4}[a-z]?)$/iu;
/** Never the first word of a longer ingredient name, so always its own ingredient ("water stabilisers"). */
const ALONE = /^(?:water|salt|sugar)$/i;
/** Always the last word of an ingredient's name ("cassava flour", "milk powder"), never the first. */
const TAIL =
  /^(?:flours?|oils?|fats?|powders?|starch(?:es)?|syrups?|extracts?|flavou?rings?|colou?rings?|emulsifiers?|stabil\p{L}*|thickeners?|preservatives?|acids?|gums?|lecithins?|sweeteners?|antioxidants?|concentrates?|pulp|puree|paste)$/iu;

function headsIn(item: string): number {
  const words = item.replace(/\([^)]*\)?/g, " ").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  let n = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i] as string;
    if (!HEAD.test(w)) continue;
    const next = words[i + 1];
    if (ALONE.test(w) || TAIL.test(w) || !next || !HEAD.test(next)) n++;
  }
  return n;
}

/**
 * How many ingredients a list names, without relying on commas: each item the label parser
 * finds counts once, or as many ingredients as it names when the commas are missing.
 */
export function ingredientCount(text: string | null | undefined): number {
  const t = (text ?? "").trim();
  if (!t) return 0;
  return parseIngredients(t)
    .items.filter((i) => /\p{L}{2}/u.test(i.text))
    .reduce((sum, i) => sum + Math.max(1, headsIn(i.text)), 0);
}

const CORE_NUTRIENTS = ["energy_kcal", "fat_g", "saturates_g", "sugars_g", "salt_g"] as const;
type Panel = Partial<Record<(typeof CORE_NUTRIENTS)[number], number | null>>;

/** Calories, fat, saturates, sugar and salt all on record. */
export function fullPanel(nutr: Panel | null | undefined): boolean {
  return !!nutr && CORE_NUTRIENTS.every((k) => typeof nutr[k] === "number" && Number.isFinite(nutr[k]));
}

function plainWater(name: string, categoryId: string): boolean {
  const w = classifyWater({ name, categoryId, kind: "drink", ingredients: [], nutr: {} } as unknown as Product);
  return !!w && PLAIN_WATER.has(w.type);
}

/** Why this product goes, or null when it stays. */
export function removalReason(p: {
  status: string;
  source: string;
  reviewNote?: string | null;
  isDemo: boolean;
  categoryId: string;
  ingredientsText: string | null | undefined;
  name?: string;
  nutr?: Panel | null;
}): RemovalReason | null {
  if (p.isDemo) return null;
  if (trustLevel(p) === "pack_checked") return null;
  const n = ingredientCount(p.ingredientsText);
  if (n >= MIN_INGREDIENTS) return null;
  const name = p.name ?? "";
  if (isStaple(p.categoryId, name)) {
    if (n > 0) return null;
    if (fullPanel(p.nutr)) return null;
    if (p.categoryId === "water" && plainWater(name, p.categoryId)) return null;
  }
  return n === 0 ? "no_ingredients" : "too_few_ingredients";
}

// ---------------------------------------------------------------- plan and apply (ops script)

export type RemovalRow = {
  id: string;
  barcode: string | null;
  name: string;
  brand: string;
  category: string;
  source: string;
  status: string;
  trust: string;
  countries: string[];
  nafdac: string | null;
  ingredientsText: string;
  ingredientCount: number;
  mayContain: string;
  labelBasis: string | null;
  servingSize: number | null;
  packSize: number | null;
  nutrition: Record<string, number | null>;
  lastCheckedAt: string | null;
  reason: RemovalReason;
  demand: number;
  scans: number;
  saves: number;
  logs: number;
};

export type RemovalPlan = {
  remove: RemovalRow[];
  total: number;
  byCategory: Record<string, { total: number; remove: number }>;
};

const num = (v: unknown): number => Number(v ?? 0);
const rowsOf = (r: unknown): Record<string, unknown>[] => (Array.isArray(r) ? r : ((r as { rows: Record<string, unknown>[] }).rows ?? []));

/** Read-only: which products the rule removes, with everything the export file needs. */
export async function planRemoval(db: Db): Promise<RemovalPlan> {
  const products = rowsOf(
    await db.execute(sql`
      select p.id, p.barcode, p.status, p.source, p.category_id, p.is_demo, p.countries, p.nafdac, p.last_checked_at,
             v.name, v.brand, v.review_note, v.ingredients_text, v.may_contain, v.label_basis, v.serving_size, v.pack_size,
             v.energy_kcal, v.fat_g, v.saturates_g, v.sugars_g, v.salt_g, v.carbs_g, v.protein_g, v.fibre_g, v.extra,
             (select coalesce(sum(d.count), 0) from product_demand d where d.product_id = p.id) as demand
      from products p left join product_versions v on v.id = p.current_version_id
      where p.merged_into_id is null and p.status in ('verified', 'unverified')
    `),
  );
  // Per-user tables sit behind row-level security: counted as the system role, ids only.
  const refs = await withSystem(db, async (tx) => {
    const count = async (table: "scans" | "saved_products" | "consumption_logs") =>
      new Map(rowsOf(await tx.execute(sql`select product_id, count(*) as n from ${sql.identifier(table)} group by product_id`)).map((r) => [String(r.product_id), num(r.n)]));
    return { scans: await count("scans"), saves: await count("saved_products"), logs: await count("consumption_logs") };
  });

  const restored = await restoredIds(db);
  const plan: RemovalPlan = { remove: [], total: products.length, byCategory: {} };
  for (const p of products) {
    const category = String(p.category_id);
    const c = (plan.byCategory[category] ??= { total: 0, remove: 0 });
    c.total++;
    const status = String(p.status);
    const source = String(p.source);
    const reviewNote = (p.review_note as string | null) ?? null;
    const ingredientsText = String(p.ingredients_text ?? "");
    const id = String(p.id);
    // Restored by the product owner (A2): never removed again by the rule.
    if (restored.has(id)) continue;
    const nutr = { energy_kcal: p.energy_kcal, fat_g: p.fat_g, saturates_g: p.saturates_g, sugars_g: p.sugars_g, salt_g: p.salt_g } as Record<string, number | null>;
    const reason = removalReason({ status, source, reviewNote, isDemo: !!p.is_demo, categoryId: category, ingredientsText, name: String(p.name ?? ""), nutr });
    if (!reason) continue;
    c.remove++;
    const extra = (p.extra ?? {}) as Record<string, number | null>;
    plan.remove.push({
      id,
      barcode: (p.barcode as string | null) ?? null,
      name: String(p.name ?? ""),
      brand: String(p.brand ?? ""),
      category,
      source,
      status,
      trust: trustLevel({ status, source, reviewNote }),
      countries: (p.countries as string[] | null) ?? [],
      nafdac: (p.nafdac as string | null) ?? null,
      ingredientsText,
      ingredientCount: ingredientCount(ingredientsText),
      mayContain: String(p.may_contain ?? ""),
      labelBasis: (p.label_basis as string | null) ?? null,
      servingSize: (p.serving_size as number | null) ?? null,
      packSize: (p.pack_size as number | null) ?? null,
      nutrition: {
        energy_kcal: (p.energy_kcal as number | null) ?? null,
        fat_g: (p.fat_g as number | null) ?? null,
        saturates_g: (p.saturates_g as number | null) ?? null,
        sugars_g: (p.sugars_g as number | null) ?? null,
        salt_g: (p.salt_g as number | null) ?? null,
        carbs_g: (p.carbs_g as number | null) ?? null,
        protein_g: (p.protein_g as number | null) ?? null,
        fibre_g: (p.fibre_g as number | null) ?? null,
        ...extra,
      },
      lastCheckedAt: p.last_checked_at ? new Date(p.last_checked_at as string).toISOString() : null,
      reason,
      demand: num(p.demand),
      scans: refs.scans.get(id) ?? 0,
      saves: refs.saves.get(id) ?? 0,
      logs: refs.logs.get(id) ?? 0,
    });
  }
  plan.remove.sort((a, b) => b.demand - a.demand || b.scans - a.scans || a.name.localeCompare(b.name));
  return plan;
}

/**
 * Takes the planned products out of the catalogue in one transaction: records them in
 * removed_products, sets them to "rejected" (so they are no longer found, shown, scored or offered
 * as alternatives), and deletes their demand counts and partner offers. One audit entry.
 *
 * Product rows and their versions stay: versions are immutable by design (A3, a database trigger
 * refuses deletes), and the row keeps old History snapshots and staff reports pointing somewhere.
 * Duplicates merged into a removed product stay merged, so they stay hidden too. Users' scans,
 * saved items and logs are kept; those screens say "This product is no longer in NutriLens".
 */
export async function applyRemoval(
  db: Db,
  ids: readonly string[],
  exportFile: string | null,
  /** A reviewer's rejection (F3): their reason and id, instead of the clean-up rule's. */
  opts: { reason?: string; actorId?: string } = {},
): Promise<number> {
  if (!ids.length) return 0;
  return db.transaction(async (tx) => {
    let removed = 0;
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = [...ids.slice(i, i + 500)];
      const rows = rowsOf(
        await tx.execute(sql`
          select products.id, products.barcode, product_versions.name, product_versions.ingredients_text
          from products left join product_versions on product_versions.id = products.current_version_id
          where ${inArray(schema.products.id, chunk)}
        `),
      );
      if (!rows.length) continue;
      await tx.insert(schema.removedProducts).values(
        rows.map((r) => ({
          productId: String(r.id),
          barcode: (r.barcode as string | null) ?? null,
          name: String(r.name ?? ""),
          reason: opts.reason ?? (ingredientCount(String(r.ingredients_text ?? "")) === 0 ? "no_ingredients" : "too_few_ingredients"),
          exportFile,
        })),
      ).onConflictDoNothing();
      // Removed again after a restore: the restore no longer protects it.
      await tx.delete(schema.restoredProducts).where(inArray(schema.restoredProducts.productId, rows.map((r) => String(r.id))));
      const got = rows.map((r) => String(r.id));
      await tx.delete(schema.offers).where(inArray(schema.offers.productId, got));
      await tx.delete(schema.productDemand).where(inArray(schema.productDemand.productId, got));
      removed += (
        await tx
          .update(schema.products)
          .set({ status: "rejected", updatedAt: new Date() })
          .where(inArray(schema.products.id, got))
          .returning({ id: schema.products.id })
      ).length;
    }
    await tx.insert(schema.auditLog).values(
      opts.reason
        ? { action: "catalogue.removed", actorId: opts.actorId ?? null, target: ids.length === 1 ? `product:${ids[0]}` : "catalogue", metadata: { removed, ids: [...ids].slice(0, 50), reason: opts.reason } }
        : { action: "catalogue.removed_bulk", actorId: opts.actorId ?? null, target: "catalogue", metadata: { removed, file: exportFile, rule: `>= ${MIN_INGREDIENTS} ingredients, or any list for staples` } },
    );
    return removed;
  });
}

/** The barcodes among these that were removed from the catalogue. */
export async function removedBarcodes(db: Db, gtins: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < gtins.length; i += 500) {
    const chunk = gtins.slice(i, i + 500);
    if (!chunk.length) continue;
    const rows = await db
      .select({ b: schema.removedProducts.barcode })
      .from(schema.removedProducts)
      .where(inArray(schema.removedProducts.barcode, chunk));
    for (const r of rows) if (r.b) out.add(r.b);
  }
  return out;
}

export async function isRemovedBarcode(db: Db, gtin: string): Promise<boolean> {
  return (await removedBarcodes(db, [gtin])).has(gtin);
}

/** True when a product id was removed (History and Saved say so instead of offering Re-check). */
export async function removedProductIds(db: Db, ids: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    if (!chunk.length) continue;
    const rows = await db
      .select({ id: schema.removedProducts.productId })
      .from(schema.removedProducts)
      .where(inArray(schema.removedProducts.productId, chunk));
    for (const r of rows) out.add(r.id);
  }
  return out;
}

// ---------------------------------------------------------------- restore (task list after Retest 4, A2)

/** Ids restored after the clean-up. Empty before migration 0018 (a dry run on an older database). */
export async function restoredIds(db: Db): Promise<Set<string>> {
  const [t] = rowsOf(await db.execute(sql`select to_regclass('restored_products') is not null as ok`));
  if (!t?.ok) return new Set();
  const rows = await db.select({ id: schema.restoredProducts.productId }).from(schema.restoredProducts);
  return new Set(rows.map((r) => r.id));
}

export type RestoreScope = "all" | "named" | "panel";

/**
 * Which exported products to restore. "all": every one. "named": all but the uncategorised and
 * junk-name records (hidden from search anyway, and they should stay removed, E2). "panel": of
 * those, only the ones with a complete nutrition panel.
 */
export function restoreScope(rows: readonly RemovalRow[], scope: RestoreScope): RemovalRow[] {
  if (scope === "all") return [...rows];
  const named = rows.filter((r) => r.category !== "uncategorised" && !isJunkName(r.name, r.brand));
  return scope === "named" ? named : named.filter((r) => fullPanel(r.nutrition));
}

/**
 * Puts exported products back, with their original ids, in one transaction: the status they had
 * (verified or unverified), their demand count (as one entry dated today, so the pack-check list
 * can rank them), and a record in restored_products; their removed_products rows are deleted.
 * Users' History, Saved and log entries point at the same ids, so they link to them again.
 * Only products still removed are touched: running it twice restores nothing new.
 */
export async function applyRestore(db: Db, rows: readonly RemovalRow[], exportFile: string): Promise<number> {
  if (!rows.length) return 0;
  const byId = new Map(rows.map((r) => [r.id, r]));
  const day = new Date().toISOString().slice(0, 10);
  return db.transaction(async (tx) => {
    let restored = 0;
    const ids = [...byId.keys()];
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      const gone = await tx
        .select({ id: schema.removedProducts.productId })
        .from(schema.removedProducts)
        .where(inArray(schema.removedProducts.productId, chunk));
      const back = gone.map((g) => g.id).filter((id) => byId.has(id));
      if (!back.length) continue;
      for (const status of ["verified", "unverified"] as const) {
        const these = back.filter((id) => (byId.get(id)?.status === "verified" ? "verified" : "unverified") === status);
        if (!these.length) continue;
        restored += (
          await tx
            .update(schema.products)
            .set({ status, updatedAt: new Date() })
            .where(sql`${inArray(schema.products.id, these)} and ${schema.products.status} = 'rejected'`)
            .returning({ id: schema.products.id })
        ).length;
      }
      await tx.delete(schema.removedProducts).where(inArray(schema.removedProducts.productId, back));
      await tx
        .insert(schema.restoredProducts)
        .values(
          back.map((id) => {
            const r = byId.get(id) as RemovalRow;
            return { productId: id, barcode: r.barcode, name: r.name, hadIngredients: r.ingredientCount > 0, exportFile };
          }),
        )
        .onConflictDoNothing();
      const demand = back.map((id) => byId.get(id) as RemovalRow).filter((r) => r.demand > 0);
      if (demand.length)
        await tx
          .insert(schema.productDemand)
          .values(demand.map((r) => ({ productId: r.id, day, count: r.demand })))
          .onConflictDoUpdate({ target: [schema.productDemand.productId, schema.productDemand.day], set: { count: sql`excluded.count` } });
    }
    await tx.insert(schema.auditLog).values({
      action: "catalogue.restored_bulk",
      actorId: null,
      target: "catalogue",
      metadata: { restored, file: exportFile },
    });
    return restored;
  });
}

/**
 * Restore from the admin page (pending issues after Retest 4, F5): puts removed products back as
 * unverified ("Community data": the status before removal isn't recorded, and unverified is the
 * safe choice), deletes their removed_products rows and records them in restored_products.
 * Only products still removed are touched.
 */
export async function restoreByIds(db: Db, ids: readonly string[], actorId: string | null): Promise<number> {
  const clean = [...new Set(ids)].filter((id) => /^[a-zA-Z0-9-]{2,80}$/.test(id)).slice(0, 500);
  if (!clean.length) return 0;
  return db.transaction(async (tx) => {
    const rows = rowsOf(
      await tx.execute(sql`
        select r.product_id, r.barcode, r.name, coalesce(v.ingredients_text, '') as ingredients_text
        from removed_products r
        join products p on p.id = r.product_id
        left join product_versions v on v.id = p.current_version_id
        where r.product_id in (${sql.join(clean.map((id) => sql`${id}`), sql`, `)}) and p.status = 'rejected' and p.merged_into_id is null
      `),
    );
    const back = rows.map((r) => String(r.product_id));
    if (!back.length) return 0;
    const restored = (
      await tx
        .update(schema.products)
        .set({ status: "unverified", updatedAt: new Date() })
        .where(inArray(schema.products.id, back))
        .returning({ id: schema.products.id })
    ).length;
    await tx.delete(schema.removedProducts).where(inArray(schema.removedProducts.productId, back));
    await tx
      .insert(schema.restoredProducts)
      .values(
        rows.map((r) => ({
          productId: String(r.product_id),
          barcode: (r.barcode as string | null) ?? null,
          name: String(r.name ?? ""),
          hadIngredients: ingredientCount(String(r.ingredients_text)) > 0,
          exportFile: null,
        })),
      )
      .onConflictDoNothing();
    await tx.insert(schema.auditLog).values({
      action: "catalogue.restored",
      actorId,
      target: back.length === 1 ? `product:${back[0]}` : "catalogue",
      metadata: { restored, ids: back.slice(0, 50) },
    });
    return restored;
  });
}

/** Removed products for the admin page (F5), newest first; search by name, barcode or id. */
export async function listRemoved(db: Db, q: string, limit = 100) {
  const term = q.trim().slice(0, 80);
  const like = `%${term.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
  const rows = rowsOf(
    await db.execute(sql`
      select r.product_id, r.barcode, r.name, r.reason, r.export_file, r.removed_at,
             coalesce(v.brand, '') as brand, coalesce(p.category_id, '') as category_id
      from removed_products r
      left join products p on p.id = r.product_id
      left join product_versions v on v.id = p.current_version_id
      ${term ? sql`where r.name ilike ${like} or r.barcode like ${`${term.replace(/[\s-]/g, "")}%`} or r.product_id ilike ${like} or v.brand ilike ${like}` : sql``}
      order by r.removed_at desc, r.name asc
      limit ${limit}
    `),
  );
  const [total] = rowsOf(await db.execute(sql`select count(*)::int as n from removed_products`));
  return {
    total: Number(total?.n ?? 0),
    items: rows.map((r) => ({
      productId: String(r.product_id),
      barcode: (r.barcode as string | null) ?? null,
      name: String(r.name ?? ""),
      brand: String(r.brand ?? ""),
      categoryId: String(r.category_id ?? ""),
      reason: String(r.reason),
      exportFile: (r.export_file as string | null) ?? null,
      removedAt: new Date(r.removed_at as string),
    })),
  };
}
