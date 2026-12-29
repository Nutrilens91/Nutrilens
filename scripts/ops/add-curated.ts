/**
 * Adds the product owner's curated list to the catalogue and completes ingredient lists from it.
 *
 *   DATABASE_URL=<db> npm run catalogue:add-curated -w @nutrilens/web -- <curated.json> [--foodinfo <list.json>] [--apply]
 *
 * curated.json:
 * - `foodinfo`: barcodes of listed products Foodinfo has. Stored from its own record
 *   (--foodinfo: its list as fetched), so they can be scanned and carry the full label.
 * - `add`: products nobody has a barcode for. Skipped when the id, or one of `unless`, is live.
 * - `fill`: records with no ingredient list, or (`replaceList`) an unreadable or cut-off one.
 *   Nutrition only fills what is empty. An archived record that gains a list comes back.
 *
 * `typical`: the ingredients are the usual recipe for that kind of product or another variant's,
 * not this pack's. The version is marked (TYPICAL_RECIPE), and the rules engine then never says
 * "no conflicts" to someone with an allergy.
 *
 * Everything stays unverified; pack-checked, pending and merged records are never touched. Safe
 * to run again. Without --apply it only says what it would do.
 */
import { readFileSync } from "node:fs";
import { connect, eq, schema } from "@nutrilens/db";
import { completenessOf, normaliseLabel, normalize, parseIngredients, type LabelBasis, type ProductKind } from "@nutrilens/rules";
import { isTypicalRecipe, TYPICAL_RECIPE } from "../../apps/web/src/lib/catalogue-quality";
import { storeExternalProduct } from "../../apps/web/src/server/external-import";
import { mapFoodinfoProduct } from "../../apps/web/src/server/foodinfo-map";
import { restoreByIds } from "../../apps/web/src/server/removed-products";

/** Label values as printed; sodium in g, as on the label form. */
type Values = Partial<Record<"energyKcal" | "fat" | "saturates" | "sugars" | "salt" | "sodium" | "carbs" | "protein" | "fibre", number>>;
interface Common {
  row: number;
  id: string;
  typical?: boolean;
  sources?: string[];
  /** The country whose recipe this is, when not Nigeria's. */
  market?: string;
  packSize?: number;
  nafdac?: string;
  basis?: LabelBasis;
  servingSize?: number;
  values?: Values;
}
interface Add extends Common {
  name: string;
  brand: string;
  categoryId: string;
  kind: ProductKind;
  ingredientsText: string;
  madeIn?: string;
  unless?: string[];
}
interface Fill extends Common {
  ingredientsText?: string;
  replaceList?: boolean;
  name?: string;
  brand?: string;
  categoryId?: string;
}
interface Curated {
  list: string;
  date: string;
  categories: { id: string; name: string; kind: ProductKind }[];
  foodinfo: string[];
  /** Our category for one of them, by barcode, where Foodinfo's own maps to the wrong one. */
  foodinfoCategory?: Record<string, string>;
  add: Add[];
  fill: Fill[];
}

const COLUMNS = ["energyKcal", "fatG", "saturatesG", "sugarsG", "saltG", "carbsG", "proteinG", "fibreG"] as const;
type Panel = Record<(typeof COLUMNS)[number], number | null>;

function panelOf(kind: ProductKind, e: Common) {
  const n = normaliseLabel({ kind, basis: e.basis ?? (kind === "drink" ? "100ml" : "100g"), servingSize: e.servingSize ?? null, ...(e.values ?? {}) });
  const panel: Panel = {
    energyKcal: n.nutr.energy_kcal, fatG: n.nutr.fat_g, saturatesG: n.nutr.saturates_g, sugarsG: n.nutr.sugars_g, saltG: n.nutr.salt_g,
    carbsG: n.carbs_g, proteinG: n.protein_g, fibreG: n.fibre_g,
  };
  return { n, panel };
}
const problemsOf = (kind: ProductKind, p: Panel) =>
  normaliseLabel({
    kind, basis: kind === "drink" ? "100ml" : "100g", energyKcal: p.energyKcal, fat: p.fatG, saturates: p.saturatesG, sugars: p.sugarsG,
    salt: p.saltG, carbs: p.carbsG, protein: p.proteinG, fibre: p.fibreG,
  }).problems;
/** The panel as label input, per 100. */
const labelOf = (p: Panel) => ({ energyKcal: p.energyKcal, fat: p.fatG, saturates: p.saturatesG, sugars: p.sugarsG, salt: p.saltG, carbs: p.carbsG, protein: p.proteinG, fibre: p.fibreG });
const itemsOf = (text: string) => (text ? parseIngredients(text).items.map((i) => i.text) : []);
const host = (u: string) => new URL(u).hostname.replace(/^www\./, "");

function noteOf(e: Common, date: string, verb: string): string {
  const from = e.sources?.length ? ` from ${[...new Set(e.sources.map(host))].join(", ")}` : "";
  return e.typical
    ? `Ingredients ${verb} on ${date}${from}: the usual recipe${e.market ? ` (as sold in ${e.market})` : " for this product"}, not read from this pack. The pack may list others, so check it.`
    : `Ingredients ${verb} on ${date}${from}. Not checked against the pack.`;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const at = args.indexOf("--foodinfo");
  const listFile = at >= 0 ? args[at + 1] : undefined;
  const file = args[0];
  const url = process.env.DATABASE_URL;
  if (!file || file.startsWith("--") || !url) {
    console.error("Usage: DATABASE_URL=<db> … <curated.json> [--foodinfo <list.json>] [--apply]");
    return 2;
  }
  const data = JSON.parse(readFileSync(file, "utf8")) as Curated;
  const h = await connect({ url });
  const db = h.db;
  const count = { foodinfo: 0, added: 0, filled: 0, already: 0, skipped: 0, restored: 0 };
  try {
    const have = new Map((await db.select().from(schema.categories)).map((c) => [c.id, c.name]));
    for (const c of data.categories) {
      if (have.has(c.id)) continue;
      console.log(`+ category ${c.name}`);
      have.set(c.id, c.name);
      if (apply) await db.insert(schema.categories).values(c).onConflictDoNothing();
    }
    const missing = [...data.add, ...data.fill].filter((e) => e.categoryId && !have.has(e.categoryId));
    if (missing.length) throw new Error(`Unknown category: ${missing.map((e) => `${e.id} ${e.categoryId}`).join(", ")}`);
    const status = new Map((await db.select({ id: schema.products.id, barcode: schema.products.barcode, status: schema.products.status, m: schema.products.mergedIntoId }).from(schema.products)).map((p) => [p.id, p]));
    const barcodes = new Set([...status.values()].map((p) => p.barcode));
    const live = (id: string) => {
      const p = status.get(id);
      return !!p && !p.m && p.status !== "rejected";
    };

    // 1. Products Foodinfo has, from its own record.
    if (data.foodinfo.length && !listFile) throw new Error("This list names Foodinfo products: give --foodinfo <list.json>.");
    const items = new Map<string, NonNullable<ReturnType<typeof mapFoodinfoProduct>>>();
    if (listFile)
      for (const raw of JSON.parse(readFileSync(listFile, "utf8")) as unknown[]) {
        const m = mapFoodinfoProduct(raw);
        if (m) items.set(m.gtin.replace(/^0+/, ""), m);
      }
    for (const b of data.foodinfo) {
      const imp = items.get(b.replace(/^0+/, ""));
      if (!imp) {
        count.skipped++;
        console.log(`! Foodinfo ${b}: not in the list given`);
      } else if (barcodes.has(imp.gtin)) count.already++;
      else {
        imp.categoryId = data.foodinfoCategory?.[b] ?? imp.categoryId;
        const stored = apply ? await storeExternalProduct(db, imp, "foodinfo") : true;
        if (stored) count.foodinfo++;
        else count.skipped++;
        console.log(`${stored ? "+" : "! not stored"} Foodinfo ${imp.gtin} ${imp.brand} | ${imp.name} | ${imp.categoryId}`);
      }
    }

    // 2. Products with no barcode on record.
    for (const e of data.add) {
      const there = [e.id, ...(e.unless ?? [])].find((id) => (id === e.id ? status.has(id) : live(id)));
      if (there) {
        count.already++;
        continue;
      }
      const { n, panel } = panelOf(e.kind, e);
      if (n.problems.length) {
        count.skipped++;
        console.log(`! ${e.id}: ${n.problems.join(" ")}`);
        continue;
      }
      console.log(`+ ${e.id} | ${e.name} | ${e.categoryId}${e.typical ? " | typical" : ""}`);
      count.added++;
      if (!apply) continue;
      await db.transaction(async (tx) => {
        await tx.insert(schema.products).values({
          id: e.id, barcode: null, status: "unverified", source: "nutrilens", categoryId: e.categoryId,
          searchText: normalize(`${e.name} ${e.brand} ${have.get(e.categoryId)}`).slice(0, 500),
          countries: ["nigeria"], nafdac: e.nafdac ?? null, madeIn: e.madeIn ?? null, lastCheckedAt: new Date(),
        });
        const [v] = await tx
          .insert(schema.productVersions)
          .values({
            productId: e.id, versionNo: 1, status: "live", categoryId: e.categoryId, kind: e.kind, name: e.name, brand: e.brand, packSize: e.packSize ?? null,
            ingredientsText: e.ingredientsText, labelBasis: e.kind === "drink" ? "100ml" : "100g", servingSize: e.servingSize ?? null, label: labelOf(panel), ...panel,
            extra: n.extra as Record<string, number | null>,
            notes: [noteOf(e, data.date, "added")],
            completeness: completenessOf({ name: e.name, brand: e.brand, packSize: e.packSize ?? null, ingredients: itemsOf(e.ingredientsText), nutr: n.nutr, categoryId: e.categoryId }),
            needsSecondReview: false, source: "import", sourceRef: e.sources?.[0] ?? null,
            reviewNote: e.typical ? `${TYPICAL_RECIPE} ${data.list}, no. ${e.row}.` : null,
          })
          .returning({ id: schema.productVersions.id });
        await tx.update(schema.products).set({ currentVersionId: v!.id }).where(eq(schema.products.id, e.id));
        await tx.insert(schema.auditLog).values({ action: "catalogue.curated_added", actorId: null, target: `product:${e.id}`, metadata: { list: data.list, row: e.row, typical: !!e.typical } });
      });
    }

    // 3. Records with no list, or an unreadable one.
    const back: string[] = [];
    for (const e of data.fill) {
      const [p] = await db.select().from(schema.products).where(eq(schema.products.id, e.id)).limit(1);
      const [v] = p?.currentVersionId ? await db.select().from(schema.productVersions).where(eq(schema.productVersions.id, p.currentVersionId)).limit(1) : [];
      if (!p || !v || p.mergedIntoId || p.status === "verified" || p.status === "pending") {
        count.skipped++;
        console.log(`! ${e.id}: ${!p || !v ? "not in this catalogue" : p.mergedIntoId ? "merged" : p.status}`);
        continue;
      }
      const old = v.ingredientsText.trim();
      const newList = !!e.ingredientsText && old !== e.ingredientsText && (!old || !!e.replaceList);
      const newCategory = !!e.categoryId && e.categoryId !== v.categoryId;
      if ((e.ingredientsText && !newList) || (!newList && !newCategory)) {
        count.already++;
        continue;
      }
      const theirs = panelOf(v.kind, e).panel;
      let panel = Object.fromEntries(COLUMNS.map((k) => [k, v[k] ?? theirs[k]])) as Panel;
      const fresh = problemsOf(v.kind, panel).filter((t) => !(v.problems ?? []).includes(t));
      if (fresh.length) {
        console.log(`  ${e.id}: list only, the nutrition doesn't fit the record (${fresh.join(" ")})`);
        panel = Object.fromEntries(COLUMNS.map((k) => [k, v[k]])) as Panel;
      }
      const gained = COLUMNS.filter((k) => v[k] === null && panel[k] !== null);
      const ingredientsText = newList ? e.ingredientsText! : v.ingredientsText;
      const categoryId = e.categoryId ?? v.categoryId;
      const name = e.name ?? v.name;
      const brand = e.brand ?? v.brand;
      const packSize = v.packSize ?? e.packSize ?? null;
      console.log(`~ ${e.id} | ${brand} | ${name}${p.status === "rejected" ? " | comes back" : ""}${newList ? (old ? ` | replaces "${old.slice(0, 60)}"` : " | list") : ""}${gained.length ? ` | ${gained.length} values` : ""}${newCategory ? ` | ${categoryId}` : ""}${e.typical ? " | typical" : ""}`);
      count.filled++;
      if (p.status === "rejected" && newList) back.push(p.id);
      if (!apply) continue;
      const { id: _id, versionNo, createdAt: _c, ...rest } = v;
      void _id;
      void _c;
      const extra = { ...(v.extra ?? {}) };
      if (typeof extra.sodium_mg !== "number" && panel.saltG !== null) extra.sodium_mg = Math.round((panel.saltG / 2.5) * 1000);
      await db.transaction(async (tx) => {
        const all = await tx.select({ n: schema.productVersions.versionNo }).from(schema.productVersions).where(eq(schema.productVersions.productId, p.id));
        const [nv] = await tx
          .insert(schema.productVersions)
          .values({
            ...rest, ...panel, name, brand, packSize, categoryId, ingredientsText, extra,
            // The label is only rewritten (per 100) when it gained values.
            ...(gained.length ? { label: labelOf(panel), labelBasis: v.kind === "drink" ? (v.labelBasis === "100g" ? ("100g" as const) : ("100ml" as const)) : ("100g" as const) } : {}),
            notes: newList ? [...v.notes, noteOf(e, data.date, old ? "replaced (the list on record was unreadable or cut off)" : "added")] : v.notes,
            completeness: completenessOf({
              name, brand, packSize, ingredients: itemsOf(ingredientsText), categoryId,
              nutr: { energy_kcal: panel.energyKcal, fat_g: panel.fatG, saturates_g: panel.saturatesG, sugars_g: panel.sugarsG, salt_g: panel.saltG },
            }),
            versionNo: Math.max(versionNo, ...all.map((r) => r.n)) + 1,
            baseVersionId: v.id, status: "live", needsSecondReview: false,
            // So the daily Foodinfo sync leaves it alone (as in fill-gaps.ts).
            source: v.source === "foodinfo" ? "import" : v.source,
            ...(newList ? { reviewNote: e.typical ? `${TYPICAL_RECIPE} ${data.list}, no. ${e.row}.` : isTypicalRecipe(v.reviewNote) ? null : v.reviewNote } : {}),
          })
          .returning({ id: schema.productVersions.id });
        await tx.update(schema.productVersions).set({ status: "superseded" }).where(eq(schema.productVersions.id, v.id));
        await tx
          .update(schema.products)
          .set({
            currentVersionId: nv!.id, categoryId, nafdac: p.nafdac ?? e.nafdac ?? null, updatedAt: new Date(), lastCheckedAt: new Date(),
            searchText: normalize(`${name} ${brand} ${have.get(categoryId) ?? ""}`).slice(0, 500),
          })
          .where(eq(schema.products.id, p.id));
        await tx.insert(schema.auditLog).values({ action: "catalogue.curated_filled", actorId: null, target: `product:${p.id}`, metadata: { list: data.list, row: e.row, typical: !!e.typical, fields: gained, ingredients: newList } });
      });
    }
    // Archived ones come back, including any an interrupted run filled but didn't restore.
    const waiting = apply
      ? (await Promise.all(data.fill.filter((e) => e.ingredientsText && status.get(e.id)?.status === "rejected").map(async (e) => ((await restoreByIds(db, [e.id], null)) ? 1 : 0)))).reduce<number>((a, b) => a + b, 0)
      : back.length;
    count.restored = waiting;
    console.log(`${apply ? "Done" : "Dry run"}: ${count.foodinfo} from Foodinfo, ${count.added} added, ${count.filled} completed (${count.restored} back from the archive), ${count.already} already there, ${count.skipped} skipped.`);
    return 0;
  } finally {
    await h.close();
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(2);
  },
);
