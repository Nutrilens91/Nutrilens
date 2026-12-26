/**
 * Fills the gaps in products that are "Not enough data" (scripts/ops/not-enough-data.ts) from
 * what can be found elsewhere: Open Food Facts as it is today, and values found by a web search
 * (the maker's page, a retailer's listing), each with the page it came from.
 *
 * It only fills what is empty: a value or an ingredient list already on record is never changed.
 * The one exception is an entry marked `replace`, for a record that is "Data under review": its
 * panel cannot be right, and the page's panel takes its place whole.
 * A filled product gets a new live version (versions are immutable) whose notes name the source
 * and say nobody checked the pack. A Foodinfo version's source becomes "import", so the daily
 * Foodinfo sync leaves it alone; the product keeps its status, so nothing becomes "Checked against pack".
 * A fill that would make the panel implausible (saturates above fat, more than 100 g in 100 g)
 * is refused and listed.
 *
 *   npm run catalogue:fill-gaps -w @nutrilens/web -- restore <not-enough-data.json> [--apply]
 *       puts back the archived products of that export whose list names at least 1 ingredient
 *   npm run catalogue:fill-gaps -w @nutrilens/web -- off <not-enough-data.json> <found.json>
 *       asks Open Food Facts for each product's barcode (15 a minute; run again to retry failures) and writes what it has
 *   npm run catalogue:fill-gaps -w @nutrilens/web -- foodinfo <not-enough-data.json> <reverify cache.json> <found.json>
 *       what Foodinfo's list (as cached by catalogue:reverify fetch --foodinfo) has for the same barcodes
 *   npm run catalogue:fill-gaps -w @nutrilens/web -- apply <found.json> [--apply]
 *       fills the gaps; an archived product that gains an ingredient list comes back (unverified)
 *   npm run catalogue:fill-gaps -w @nutrilens/web -- estimate <not-enough-data.json> [--apply]
 *       writes 0 for values that need no label (salt in a list with nothing salty, fat in a soft
 *       drink…), marked as estimates in the product's notes
 *   npm run catalogue:fill-gaps -w @nutrilens/web -- correct <corrections.json> [--apply]
 *       fixes records that are "Data under review" for a reason that needs no pack (see correct())
 *   npm run catalogue:fill-gaps -w @nutrilens/web -- merge <merges.json> [--apply]
 *       merges records of the same product; the survivor first takes what the other has and it lacks
 *
 * found.json: { products: [{ id, basis: "100g" | "100ml" | "serving", servingSize?, values: {
 *   energy_kcal, energy_kj, fat_g, saturates_g, sugars_g, salt_g, sodium_mg, carbs_g, protein_g,
 *   fibre_g }, ingredientsText?, mayContain?, sources: [url], match: "exact" | "other_size" |
 *   "other_market" | "uncertain", market?, nutritionOnly?, replace?, note? }] }. "uncertain" entries
 *   are never applied; "other_market" ones give nutrition only, with the country in the note.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { completenessOf, normaliseLabel, normalize, parseIngredients, type LabelBasis } from "@nutrilens/rules";
import { eq, schema } from "@nutrilens/db";
import { getDb } from "../../apps/web/src/server/db";
import { mapOffProduct, OFF_FIELDS } from "../../apps/web/src/server/off-map";
import { mapFoodinfoProduct } from "../../apps/web/src/server/foodinfo-map";
import { mergeProducts } from "../../apps/web/src/server/catalogue-admin";
import { applyRestore, restoreByIds, type RemovalRow } from "../../apps/web/src/server/removed-products";

type Values = Partial<Record<"energy_kcal" | "energy_kj" | "fat_g" | "saturates_g" | "sugars_g" | "salt_g" | "sodium_mg" | "carbs_g" | "protein_g" | "fibre_g", number | null>>;
interface Found {
  id: string;
  basis: LabelBasis;
  servingSize?: number | null;
  values: Values;
  ingredientsText?: string | null;
  mayContain?: string | null;
  sources: string[];
  match: "exact" | "other_size" | "other_market" | "uncertain";
  /** The country whose pack the page describes, for "other_market". */
  market?: string | null;
  /** Nutrition only: the ingredient list and allergen statement of the page are not used (always so for another market's pack). */
  nutritionOnly?: boolean;
  /**
   * The record's panel cannot be right (it is "Data under review") and the page gives the right
   * one: the page's values take the place of all eight, and what the page doesn't state is empty.
   */
  replace?: boolean;
  note?: string;
  /** One more sentence for the product's own notes, e.g. that a value was worked out and not printed. */
  say?: string;
}
type ExportRow = RemovalRow & { action: string };

const has = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const today = () => new Date().toISOString().slice(0, 10);

function host(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

async function restore(file: string, apply: boolean): Promise<number> {
  const rows = (JSON.parse(readFileSync(file, "utf8")) as { products: ExportRow[] }).products.filter((r) => r.action === "archive" && r.ingredientCount >= 1);
  console.log(`Archived products with at least 1 ingredient: ${rows.length}.`);
  if (!apply) {
    console.log("Dry run. Add --apply to put them back.");
    return 0;
  }
  const n = await applyRestore(await getDb(), rows, file.split(/[\\/]/).pop() ?? file);
  console.log(`Restored ${n} products with the status they had.`);
  return 0;
}

async function off(file: string, outFile: string): Promise<number> {
  const rows = (JSON.parse(readFileSync(file, "utf8")) as { products: ExportRow[] }).products.filter((r) => r.barcode);
  // Run again to retry the ones that failed: what an earlier run found is kept and not asked for again.
  const out: Found[] = existsSync(outFile) ? (JSON.parse(readFileSync(outFile, "utf8")) as { products: Found[] }).products : [];
  const done = new Set(out.map((f) => f.id));
  let absent = 0;
  let failed = 0;
  for (const [i, r] of rows.entries()) {
    if (done.has(r.id)) continue;
    try {
      const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${r.barcode}.json?fields=${OFF_FIELDS}`, {
        headers: { "User-Agent": "NutriLens/0.1 (packaged-food lookup; Nigeria)", Accept: "application/json" },
        signal: AbortSignal.timeout(15000),
      });
      if (res.status === 404) absent++;
      else if (!res.ok) failed++;
      else {
        const m = mapOffProduct(r.barcode as string, await res.json());
        if (!m) absent++;
        else {
          const l = m.label;
          out.push({
            id: r.id,
            basis: m.basis,
            servingSize: m.servingSize,
            values: {
              energy_kcal: l.energyKcal, energy_kj: l.energyKj, fat_g: l.fat, saturates_g: l.saturates, sugars_g: l.sugars, salt_g: l.salt,
              sodium_mg: has(l.sodium) ? l.sodium * 1000 : null, carbs_g: l.carbs, protein_g: l.protein, fibre_g: l.fibre,
            },
            ingredientsText: m.ingredientsText,
            mayContain: m.mayContain,
            sources: [m.sourceRef],
            match: "exact",
          });
        }
      }
    } catch {
      failed++;
    }
    if ((i + 1) % 25 === 0) console.log(`  ${i + 1} of ${rows.length}`);
    await new Promise((r) => setTimeout(r, 4000));
  }
  writeFileSync(outFile, JSON.stringify({ createdAt: new Date().toISOString(), products: out }, null, 2));
  console.log(`Open Food Facts has ${out.length} of ${rows.length} (${absent} absent, ${failed} failed). Wrote ${outFile}.`);
  return 0;
}

/** What Foodinfo holds for the same barcodes, from a reverify cache (no network, no lookups spent). */
function foodinfo(file: string, cacheFile: string, outFile: string): number {
  const rows = (JSON.parse(readFileSync(file, "utf8")) as { products: ExportRow[] }).products.filter((r) => r.barcode);
  const cache = (JSON.parse(readFileSync(cacheFile, "utf8")) as { foodinfo: Record<string, { item?: unknown }> }).foodinfo ?? {};
  const out: Found[] = [];
  for (const r of rows) {
    const item = cache[r.barcode as string]?.item;
    const m = item ? mapFoodinfoProduct(item as Parameters<typeof mapFoodinfoProduct>[0]) : null;
    if (!m) continue;
    const l = m.label;
    out.push({
      id: r.id,
      basis: m.basis,
      servingSize: m.servingSize,
      values: {
        energy_kcal: l.energyKcal, energy_kj: l.energyKj, fat_g: l.fat, saturates_g: l.saturates, sugars_g: l.sugars, salt_g: l.salt,
        sodium_mg: has(l.sodium) ? l.sodium * 1000 : null, carbs_g: l.carbs, protein_g: l.protein, fibre_g: l.fibre,
      },
      ingredientsText: m.ingredientsText,
      mayContain: m.mayContain,
      sources: [`https://hellofoodinfo.com/products/${r.barcode}`],
      match: "exact",
    });
  }
  writeFileSync(outFile, JSON.stringify({ createdAt: new Date().toISOString(), products: out }, null, 2));
  console.log(`Foodinfo's cached list has ${out.length} of ${rows.length}. Wrote ${outFile}.`);
  return 0;
}

async function applyFound(file: string, apply: boolean): Promise<number> {
  const found = (JSON.parse(readFileSync(file, "utf8")) as { products: Found[] }).products;
  const db = await getDb();
  const tally = { filled: 0, nothingNew: 0, uncertain: 0, refused: 0, skipped: 0, restored: 0 };
  const gained: Record<string, number> = {};
  const back: string[] = [];
  for (const f of found) {
    if (f.match === "uncertain" || !f.sources?.length) {
      tally.uncertain++;
      continue;
    }
    const [p] = await db.select().from(schema.products).where(eq(schema.products.id, f.id)).limit(1);
    const [v] = p?.currentVersionId ? await db.select().from(schema.productVersions).where(eq(schema.productVersions.id, p.currentVersionId)).limit(1) : [];
    // A pack-checked record is staff's: web data never goes on top of it.
    if (!p || !v || p.mergedIntoId || p.status === "verified" || p.status === "pending") {
      tally.skipped++;
      continue;
    }
    const x = f.values ?? {};
    const theirs = normaliseLabel({
      kind: v.kind, basis: f.basis, servingSize: f.servingSize ?? null,
      energyKcal: x.energy_kcal, energyKj: x.energy_kj, fat: x.fat_g, saturates: x.saturates_g, sugars: x.sugars_g, salt: x.salt_g,
      sodium: has(x.sodium_mg) ? x.sodium_mg / 1000 : null, carbs: x.carbs_g, protein: x.protein_g, fibre: x.fibre_g,
    });
    const page = {
      energyKcal: theirs.nutr.energy_kcal, fatG: theirs.nutr.fat_g, saturatesG: theirs.nutr.saturates_g, sugarsG: theirs.nutr.sugars_g,
      saltG: theirs.nutr.salt_g, carbsG: theirs.carbs_g, proteinG: theirs.protein_g, fibreG: theirs.fibre_g,
    };
    // Another market's recipe never replaces a panel, and never supplies an ingredient list.
    const otherMarket = f.match === "other_market";
    const replace = !!f.replace && !otherMarket && Object.values(page).filter(has).length >= 3;
    const keys = Object.keys(page) as (keyof typeof page)[];
    const merged = Object.fromEntries(keys.map((k) => [k, replace ? page[k] : (v[k] ?? page[k])])) as typeof page;
    const noList = otherMarket || !!f.nutritionOnly;
    const ingredientsText = v.ingredientsText.trim() || noList ? v.ingredientsText : (f.ingredientsText ?? "").replace(/\s+/g, " ").trim().slice(0, 2000);
    const mayContain = v.mayContain.trim() || v.ingredientsText.trim() || noList ? v.mayContain : (f.mayContain ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
    const newFields = keys.filter((k) => (replace ? v[k] !== merged[k] : !has(v[k]) && has(merged[k])));
    const newList = !v.ingredientsText.trim() && !!ingredientsText;
    if (!newFields.length && !newList) {
      tally.nothingNew++;
      continue;
    }
    // The merged panel, per 100: the same plausibility checks an import gets.
    const check = normaliseLabel({
      kind: v.kind, basis: v.kind === "drink" ? "100ml" : "100g",
      energyKcal: merged.energyKcal, fat: merged.fatG, saturates: merged.saturatesG, sugars: merged.sugarsG, salt: merged.saltG,
      carbs: merged.carbsG, protein: merged.proteinG, fibre: merged.fibreG,
    });
    const fresh = check.problems.filter((t) => replace || !(v.problems ?? []).includes(t));
    if (fresh.length) {
      tally.refused++;
      console.log(`  refused ${v.name} [${p.id}]: ${fresh.join(" ")} (${f.sources[0]})`);
      continue;
    }
    const where = [...new Set(f.sources.map(host).filter(Boolean))].slice(0, 3).join(", ");
    const what = [newList ? "ingredient list" : "", newFields.length ? "nutrition values" : ""].filter(Boolean).join(" and ");
    const whose = f.match === "other_size" ? " (another pack size of the same product)" : otherMarket ? ` (the pack sold in ${f.market || "another country"}: the recipe sold in Nigeria may differ)` : "";
    const note = (replace
      ? `Nutrition values replaced on ${today()} with the panel from ${where}${whose}: the earlier values could not be right. Not checked against the pack.`
      : `Missing ${what} added on ${today()} from ${where}${whose}. Not checked against the pack.`) + (f.say ? ` ${f.say}` : "");
    const ingredients = ingredientsText ? parseIngredients(ingredientsText).items.map((i) => i.text) : [];
    const nutr = { energy_kcal: merged.energyKcal, fat_g: merged.fatG, saturates_g: merged.saturatesG, sugars_g: merged.sugarsG, salt_g: merged.saltG };
    const extra = { ...(v.extra ?? {}) };
    if (replace) delete extra.sodium_mg;
    if (!has(extra.sodium_mg) && has(merged.saltG)) extra.sodium_mg = Math.round((merged.saltG / 2.5) * 1000);
    for (const k of newFields) gained[k] = (gained[k] ?? 0) + 1;
    if (newList) gained.ingredients = (gained.ingredients ?? 0) + 1;
    tally.filled++;
    if (p.status === "rejected" && ingredients.length) back.push(p.id);
    if (!apply) continue;
    const { id: _id, versionNo, createdAt: _c, ...rest } = v;
    void _id;
    void _c;
    await db.transaction(async (tx) => {
      const all = await tx.select({ n: schema.productVersions.versionNo }).from(schema.productVersions).where(eq(schema.productVersions.productId, p.id));
      const next = Math.max(versionNo, ...all.map((r) => r.n)) + 1;
      const [nv] = await tx
        .insert(schema.productVersions)
        .values({
          ...rest,
          ...merged,
          ingredientsText,
          mayContain,
          // The stored label follows the panel, so a later staff edit starts from what is shown.
          // A drink labelled per 100 g keeps that basis, and with it the "unit not confirmed" notice.
          labelBasis: v.kind === "drink" ? (v.labelBasis === "100g" ? "100g" : "100ml") : "100g",
          label: { energyKcal: merged.energyKcal, fat: merged.fatG, saturates: merged.saturatesG, sugars: merged.sugarsG, salt: merged.saltG, carbs: merged.carbsG, protein: merged.proteinG, fibre: merged.fibreG },
          extra,
          ...(replace ? { problems: check.problems } : {}),
          notes: [...v.notes, note],
          completeness: completenessOf({ name: v.name, brand: v.brand, packSize: v.packSize, ingredients, nutr, categoryId: v.categoryId }),
          versionNo: next,
          baseVersionId: v.id,
          status: "live",
          needsSecondReview: false,
          // Only a Foodinfo version changes source: that is what makes the daily sync leave it
          // alone. An Open Food Facts version keeps its source and the link to its record.
          source: v.source === "foodinfo" ? "import" : v.source,
          sourceRef: v.source === "foodinfo" ? (f.sources[0]?.slice(0, 500) ?? v.sourceRef) : v.sourceRef,
        })
        .returning({ id: schema.productVersions.id });
      await tx.update(schema.productVersions).set({ status: "superseded" }).where(eq(schema.productVersions.id, v.id));
      await tx.update(schema.products).set({ currentVersionId: nv!.id, updatedAt: new Date(), lastCheckedAt: new Date() }).where(eq(schema.products.id, p.id));
      await tx.insert(schema.auditLog).values({ action: "catalogue.gaps_filled", actorId: null, target: `product:${p.id}`, metadata: { fields: newFields, ingredients: newList, sources: f.sources.slice(0, 3), match: f.match, replace } });
    });
  }
  if (apply && back.length) tally.restored = await restoreByIds(db, back, null);
  console.log(`${apply ? "Filled" : "Would fill"} ${tally.filled} products; ${tally.nothingNew} had nothing new, ${tally.uncertain} uncertain or unsourced, ${tally.refused} refused as implausible, ${tally.skipped} skipped (pack-checked, pending, merged or unknown).`);
  console.log("Gained:", Object.entries(gained).map(([k, n]) => `${k} ${n}`).join(", ") || "nothing");
  console.log(apply ? `Archived products brought back with an ingredient list: ${tally.restored}.` : `Archived products that would come back: ${back.length}. Dry run: add --apply.`);
  return 0;
}

/** An ingredient that brings salt or sodium with it. */
const SALTY = /\b(salt|sodium|msg|monosodium|glutamate|bouillon|seasoning|stock|soy sauce|brine|baking (?:soda|powder)|bicarbonate|raising agent|e[2-6][0-9]{2}[a-z]?)\b/i;
/** An ingredient that brings fat with it. */
const FATTY = /\b(milk|cream|oil|fat|butter|coconut|cocoa|chocolate|nut|nuts|peanut|almond|soya|soy|egg|creamer|yoghurt|yogurt)\b/i;
/** An ingredient that brings sugar with it. */
const SUGARY = /\b(sugar|syrup|glucose|fructose|dextrose|sucrose|maltose|honey|molasses|juice|fruit|milk|lactose|malt|tomato|maltodextrin|caramel|date|raisin|chocolate|cocoa)\b/i;
/** Milk carries sodium of its own, whatever the list says: never estimated. */
const DAIRY = new Set(["milk", "milk-powder", "yoghurt", "yoghurt-drinks", "custard"]);
/** Staples with next to no sugar. Flour and pasta have a few grams of their own: not estimated. */
const NO_SUGAR = new Set(["cooking-oil", "rice"]);

/**
 * Values no label is needed for (the product owner's decision of 2026-12-24): with an ingredient
 * list on record that names nothing salty, salt is 0; a drink whose list names nothing fatty has
 * 0 fat; saturates are 0 where fat is 0; sugar is 0 in oil and plain rice, and where carbohydrate
 * is 0. Each is written as 0 with a note saying it is an estimate, not a label value. Only for
 * the products the audit lists as fillable (not-enough-data.ts), never a pack-checked one.
 */
async function estimate(file: string, apply: boolean): Promise<number> {
  const rows = (JSON.parse(readFileSync(file, "utf8")) as { products: ExportRow[] }).products.filter((r) => r.action === "likely_zero" || r.action === "fill_from_record");
  const db = await getDb();
  let done = 0;
  for (const r of rows) {
    const [p] = await db.select().from(schema.products).where(eq(schema.products.id, r.id)).limit(1);
    const [v] = p?.currentVersionId ? await db.select().from(schema.productVersions).where(eq(schema.productVersions.id, p.currentVersionId)).limit(1) : [];
    if (!p || !v || p.mergedIntoId || (p.status !== "unverified" && p.status !== "rejected")) continue;
    const list = v.ingredientsText.trim() ? parseIngredients(v.ingredientsText).items.map((i) => i.text) : [];
    if (!list.length) continue;
    const set: { saltG?: number; fatG?: number; saturatesG?: number; sugarsG?: number } = {};
    const why: string[] = [];
    if (!has(v.saltG) && !DAIRY.has(v.categoryId) && !list.some((i) => SALTY.test(i))) {
      set.saltG = 0;
      why.push("salt 0 g (no salt or sodium ingredient in the list)");
    }
    if (!has(v.fatG) && v.kind === "drink" && !list.some((i) => FATTY.test(i))) {
      set.fatG = 0;
      why.push("fat 0 g (a drink with no fat ingredient in the list)");
    }
    if (!has(v.saturatesG) && (v.fatG ?? set.fatG) === 0) {
      set.saturatesG = 0;
      why.push("saturated fat 0 g (no fat)");
    }
    if (!has(v.sugarsG) && (v.carbsG === 0 || (NO_SUGAR.has(v.categoryId) && !list.some((i) => SUGARY.test(i))))) {
      set.sugarsG = 0;
      why.push(v.carbsG === 0 ? "sugars 0 g (no carbohydrate)" : "sugars 0 g (a plain staple with no sugar ingredient)");
    }
    if (!why.length) continue;
    done++;
    console.log(`  ${v.name} [${p.id}] ${v.categoryId}: ${why.join("; ")}`);
    if (!apply) continue;
    const { id: _id, versionNo, createdAt: _c, ...rest } = v;
    void _id;
    void _c;
    const nutr = { energy_kcal: v.energyKcal, fat_g: set.fatG ?? v.fatG, saturates_g: set.saturatesG ?? v.saturatesG, sugars_g: set.sugarsG ?? v.sugarsG, salt_g: set.saltG ?? v.saltG };
    const extra = { ...(v.extra ?? {}) };
    if (set.saltG === 0 && !has(extra.sodium_mg)) extra.sodium_mg = 0;
    await db.transaction(async (tx) => {
      const all = await tx.select({ n: schema.productVersions.versionNo }).from(schema.productVersions).where(eq(schema.productVersions.productId, p.id));
      const [nv] = await tx
        .insert(schema.productVersions)
        .values({
          ...rest,
          ...set,
          extra,
          notes: [...v.notes, `Estimated on ${today()}, not taken from the label: ${why.join("; ")}. Check the pack.`],
          completeness: completenessOf({ name: v.name, brand: v.brand, packSize: v.packSize, ingredients: list, nutr, categoryId: v.categoryId }),
          versionNo: Math.max(versionNo, ...all.map((x) => x.n)) + 1,
          baseVersionId: v.id,
          status: "live",
          needsSecondReview: false,
          source: v.source === "foodinfo" ? "import" : v.source,
        })
        .returning({ id: schema.productVersions.id });
      await tx.update(schema.productVersions).set({ status: "superseded" }).where(eq(schema.productVersions.id, v.id));
      await tx.update(schema.products).set({ currentVersionId: nv!.id, updatedAt: new Date() }).where(eq(schema.products.id, p.id));
      await tx.insert(schema.auditLog).values({ action: "catalogue.values_estimated", actorId: null, target: `product:${p.id}`, metadata: { set, why } });
    });
  }
  console.log(`${apply ? "Estimated" : "Would estimate"} values on ${done} of ${rows.length} products.${apply ? "" : " Dry run: add --apply."}`);
  return 0;
}

interface Correction {
  id: string;
  kind?: "food" | "drink";
  categoryId?: string;
  /** true: the serving size on record is a placeholder (100 g of milk powder) and is dropped. */
  dropServing?: boolean;
  /** Values that cannot be right and are taken off the record: "saltG", "energyKcal"… */
  clear?: ("energyKcal" | "fatG" | "saturatesG" | "sugarsG" | "saltG" | "carbsG" | "proteinG" | "fibreG")[];
  /** Text on record that is wrong (a name that belongs to another product, an unreadable ingredient list). */
  set?: { name?: string; brand?: string; ingredientsText?: string; mayContain?: string };
  why: string;
}
const LABEL_KEY = { energyKcal: "energyKcal", fatG: "fat", saturatesG: "saturates", sugarsG: "sugars", saltG: "salt", carbsG: "carbs", proteinG: "protein", fibreG: "fibre" } as const;

/**
 * Corrections to records that are "Data under review" for a reason that needs no pack: a cooking
 * oil or a powder filed as a drink, a product in the wrong category, a placeholder serving size,
 * one value that is physically impossible (taken off the record: it then reads as missing).
 * corrections.json: { corrections: Correction[] }. Never a pack-checked product.
 */
async function correct(file: string, apply: boolean): Promise<number> {
  const list = (JSON.parse(readFileSync(file, "utf8")) as { corrections: Correction[] }).corrections;
  const db = await getDb();
  const cats = new Map((await db.select().from(schema.categories)).map((c) => [c.id, c.name]));
  let done = 0;
  for (const c of list) {
    const [p] = await db.select().from(schema.products).where(eq(schema.products.id, c.id)).limit(1);
    const [v] = p?.currentVersionId ? await db.select().from(schema.productVersions).where(eq(schema.productVersions.id, p.currentVersionId)).limit(1) : [];
    if (!p || !v || p.mergedIntoId || p.status !== "unverified") {
      console.log(`  skipped ${c.id}: ${!p || !v ? "not found" : p.status}`);
      continue;
    }
    if (c.categoryId && !cats.has(c.categoryId)) {
      console.log(`  skipped ${c.id}: no category ${c.categoryId}`);
      continue;
    }
    const kind = c.kind ?? v.kind;
    const categoryId = c.categoryId ?? v.categoryId;
    const cleared = Object.fromEntries((c.clear ?? []).filter((k) => has(v[k])).map((k) => [k, null]));
    const label = { ...v.label };
    for (const k of Object.keys(cleared) as (keyof typeof LABEL_KEY)[]) label[LABEL_KEY[k]] = null;
    const extra = { ...(v.extra ?? {}) };
    if ("saltG" in cleared) {
      delete extra.sodium_mg;
      label.sodium = null;
    }
    const servingSize = c.dropServing ? null : v.servingSize;
    const text = Object.fromEntries(Object.entries(c.set ?? {}).filter(([k, x]) => typeof x === "string" && x !== v[k as "name"]));
    if (kind === v.kind && categoryId === v.categoryId && !Object.keys(cleared).length && servingSize === v.servingSize && !Object.keys(text).length) continue;
    const m = { ...v, ...cleared, ...text } as typeof v;
    const check = normaliseLabel({ kind, basis: kind === "drink" ? "100ml" : "100g", energyKcal: m.energyKcal, fat: m.fatG, saturates: m.saturatesG, sugars: m.sugarsG, salt: m.saltG, carbs: m.carbsG, protein: m.proteinG, fibre: m.fibreG });
    done++;
    console.log(`  ${v.name} [${p.id}]: ${c.why}`);
    if (!apply) continue;
    const { id: _id, versionNo, createdAt: _c, ...rest } = v;
    void _id;
    void _c;
    const ingredients = m.ingredientsText ? parseIngredients(m.ingredientsText).items.map((i) => i.text) : [];
    await db.transaction(async (tx) => {
      const all = await tx.select({ n: schema.productVersions.versionNo }).from(schema.productVersions).where(eq(schema.productVersions.productId, p.id));
      const [nv] = await tx
        .insert(schema.productVersions)
        .values({
          ...rest,
          ...cleared,
          ...text,
          kind,
          categoryId,
          servingSize,
          // Stored per 100 already; only a per-serving label keeps its basis (and then its serving size).
          labelBasis: v.labelBasis === "serving" && !c.dropServing ? "serving" : kind === "drink" ? (v.labelBasis === "100g" ? "100g" : "100ml") : "100g",
          label,
          extra,
          problems: check.problems,
          notes: [...v.notes, `Corrected on ${today()}: ${c.why} Not checked against the pack.`],
          completeness: completenessOf({ name: m.name, brand: m.brand, packSize: v.packSize, ingredients, nutr: { energy_kcal: m.energyKcal, fat_g: m.fatG, saturates_g: m.saturatesG, sugars_g: m.sugarsG, salt_g: m.saltG }, categoryId }),
          versionNo: Math.max(versionNo, ...all.map((x) => x.n)) + 1,
          baseVersionId: v.id,
          status: "live",
          needsSecondReview: false,
          source: v.source === "foodinfo" ? "import" : v.source,
        })
        .returning({ id: schema.productVersions.id });
      await tx.update(schema.productVersions).set({ status: "superseded" }).where(eq(schema.productVersions.id, v.id));
      await tx
        .update(schema.products)
        .set({ currentVersionId: nv!.id, categoryId, searchText: normalize(`${m.name} ${m.brand} ${cats.get(categoryId) ?? ""}`).slice(0, 500), updatedAt: new Date() })
        .where(eq(schema.products.id, p.id));
      await tx.insert(schema.auditLog).values({ action: "catalogue.record_corrected", actorId: null, target: `product:${p.id}`, metadata: { ...c } });
    });
  }
  console.log(`${apply ? "Corrected" : "Would correct"} ${done} of ${list.length} products.${apply ? "" : " Dry run: add --apply."}`);
  return 0;
}

/**
 * Merges records of the same product (merges.json: { merges: [{ from, into, why }] }). First the
 * surviving record takes what the other has and it lacks (a value, an ingredient list, a "may
 * contain" statement), so nothing is lost; then `from` redirects to `into` the way an admin's
 * merge does (catalogue-admin.ts mergeProducts): both barcodes keep working, saved items follow.
 * Only for records with the same panel: two pack sizes with their own data stay two records.
 */
async function merge(file: string, apply: boolean): Promise<number> {
  const list = (JSON.parse(readFileSync(file, "utf8")) as { merges: { from: string; into: string; why: string }[] }).merges;
  const db = await getDb();
  const load = async (id: string) => {
    const [p] = await db.select().from(schema.products).where(eq(schema.products.id, id)).limit(1);
    const [v] = p?.currentVersionId ? await db.select().from(schema.productVersions).where(eq(schema.productVersions.id, p.currentVersionId)).limit(1) : [];
    return p && v ? { p, v } : null;
  };
  const KEYS = ["energyKcal", "fatG", "saturatesG", "sugarsG", "saltG", "carbsG", "proteinG", "fibreG"] as const;
  let done = 0;
  for (const m of list) {
    const from = await load(m.from);
    const into = await load(m.into);
    if (!from || !into || from.p.mergedIntoId || into.p.mergedIntoId || into.p.status === "rejected" || from.p.status === "verified" || into.p.status === "verified") {
      console.log(`  skipped ${m.from} -> ${m.into}: not found, already merged, archived or pack-checked`);
      continue;
    }
    const v = into.v;
    const gain = Object.fromEntries(KEYS.filter((k) => !has(v[k]) && has(from.v[k])).map((k) => [k, from.v[k]]));
    const ingredientsText = v.ingredientsText.trim() ? v.ingredientsText : from.v.ingredientsText;
    const mayContain = v.mayContain.trim() ? v.mayContain : from.v.mayContain;
    const gained = [...Object.keys(gain), ...(ingredientsText !== v.ingredientsText ? ["ingredients"] : []), ...(mayContain !== v.mayContain ? ["mayContain"] : [])];
    done++;
    console.log(`  ${from.v.name.slice(0, 34)} [${m.from}] -> ${v.name.slice(0, 34)} [${m.into}]${gained.length ? `; the survivor gains ${gained.join(", ")}` : ""}`);
    if (!apply) continue;
    if (gained.length) {
      const { id: _id, versionNo, createdAt: _c, ...rest } = v;
      void _id;
      void _c;
      const merged = { ...v, ...gain } as typeof v;
      const ingredients = ingredientsText ? parseIngredients(ingredientsText).items.map((i) => i.text) : [];
      const extra = { ...(v.extra ?? {}) };
      if (!has(extra.sodium_mg) && has(merged.saltG)) extra.sodium_mg = Math.round((merged.saltG / 2.5) * 1000);
      await db.transaction(async (tx) => {
        const all = await tx.select({ n: schema.productVersions.versionNo }).from(schema.productVersions).where(eq(schema.productVersions.productId, into.p.id));
        const [nv] = await tx
          .insert(schema.productVersions)
          .values({
            ...rest,
            ...gain,
            ingredientsText,
            mayContain,
            extra,
            notes: [...v.notes, `Missing ${gained.includes("ingredients") ? "ingredient list" : "values"} taken on ${today()} from another record of this product (barcode ${from.p.barcode ?? "none"}), merged into this one. Not checked against the pack.`],
            completeness: completenessOf({ name: v.name, brand: v.brand, packSize: v.packSize, ingredients, nutr: { energy_kcal: merged.energyKcal, fat_g: merged.fatG, saturates_g: merged.saturatesG, sugars_g: merged.sugarsG, salt_g: merged.saltG }, categoryId: v.categoryId }),
            versionNo: Math.max(versionNo, ...all.map((x) => x.n)) + 1,
            baseVersionId: v.id,
            status: "live",
            needsSecondReview: false,
            source: v.source === "foodinfo" ? "import" : v.source,
          })
          .returning({ id: schema.productVersions.id });
        await tx.update(schema.productVersions).set({ status: "superseded" }).where(eq(schema.productVersions.id, v.id));
        await tx.update(schema.products).set({ currentVersionId: nv!.id, updatedAt: new Date() }).where(eq(schema.products.id, into.p.id));
      });
    }
    const r = await mergeProducts({ role: "admin", userId: null } as unknown as Parameters<typeof mergeProducts>[0], m.from, m.into);
    if (!r.ok) console.log(`    not merged: ${r.error}`);
  }
  console.log(`${apply ? "Merged" : "Would merge"} ${done} of ${list.length} records.${apply ? "" : " Dry run: add --apply."}`);
  return 0;
}

async function main(): Promise<number> {
  if (!process.env.DATABASE_URL && !process.env.DATABASE_DIR) {
    console.error("Set DATABASE_URL (or DATABASE_DIR for a PGlite database).");
    return 2;
  }
  const [cmd, a, b, c] = process.argv.slice(2).filter((x) => !x.startsWith("--"));
  const apply = process.argv.includes("--apply");
  if (cmd === "restore" && a) return restore(a, apply);
  if (cmd === "off" && a && b) return off(a, b);
  if (cmd === "foodinfo" && a && b && c) return foodinfo(a, b, c);
  if (cmd === "apply" && a) return applyFound(a, apply);
  if (cmd === "estimate" && a) return estimate(a, apply);
  if (cmd === "correct" && a) return correct(a, apply);
  if (cmd === "merge" && a) return merge(a, apply);
  console.error("Usage: restore <export.json> [--apply] | off <export.json> <found.json> | foodinfo <export.json> <cache.json> <found.json> | apply <found.json> [--apply] | estimate <export.json> [--apply] | correct <corrections.json> [--apply] | merge <merges.json> [--apply]");
  return 2;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
