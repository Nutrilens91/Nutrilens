/**
 * Writes the owner's working set of 2026-12-29 into the product records it names.
 *
 *   DATABASE_URL=<db> npx tsx scripts/ops/apply-enhancements.ts data/library-enhancements-2026-12-29.json [--apply]
 *
 * Per product, only what the file gives and the record lacks:
 * - `packSize`: read from the product's own name. Only fills an empty pack size.
 * - `borrowed`: label values from another record of the same product. Only fills empty values.
 * - `webValues`: label values from the web listing the ingredients came from. Only fills empty values.
 * - `ingredients`: a list found online. Fills an empty list, or replaces one that is itself only a
 *   usual recipe. `typical`: another market's or another variant's recipe, marked TYPICAL_RECIPE
 *   so the rules engine never says "no conflicts" to someone with an allergy.
 * - `per100`: the values were recorded "per serving" but are more than the pack can hold: they
 *   are per 100 g, and the record says so from now on.
 * - `brand`, `categoryId` (`kindIfMoved` with it), `manufacturer`, `description`.
 *
 * Typical-value estimates are NOT in the file and are never written: a record holds what a label
 * says, and the app already estimates a rating from what is usual for the category.
 *
 * Everything stays unverified; pack-checked, pending, archived and merged records are never
 * touched. Safe to run again. Without --apply it only says what it would do.
 */
import { readFileSync } from "node:fs";
import { connect, eq, schema } from "@nutrilens/db";
import { completenessOf, normaliseLabel, normalize, parseIngredients, type ProductKind } from "@nutrilens/rules";
import { isTypicalRecipe, TYPICAL_RECIPE } from "../../apps/web/src/lib/catalogue-quality";

type Key = "energyKcal" | "fat" | "saturates" | "sugars" | "salt";
type Values = Partial<Record<Key, number>>;
interface Change {
  no: number;
  id: string;
  name: string;
  packSize?: number;
  borrowed?: Values;
  borrowedFrom?: string[];
  webValues?: Values;
  ingredients?: { text: string; match: string; typical: boolean; source?: string; market?: string };
  per100?: boolean;
  brand?: string;
  categoryId?: string;
  kindIfMoved?: ProductKind;
  manufacturer?: string;
  description?: string;
}
interface File {
  list: string;
  date: string;
  products: Change[];
}

const COLUMN = { energyKcal: "energyKcal", fat: "fatG", saturates: "saturatesG", sugars: "sugarsG", salt: "saltG" } as const;
const WORD: Record<Key, string> = { energyKcal: "energy", fat: "fat", saturates: "saturated fat", sugars: "sugars", salt: "salt" };
const PANEL = ["energyKcal", "fatG", "saturatesG", "sugarsG", "saltG", "carbsG", "proteinG", "fibreG"] as const;
type Panel = Record<(typeof PANEL)[number], number | null>;

const labelOf = (p: Panel) => ({ energyKcal: p.energyKcal, fat: p.fatG, saturates: p.saturatesG, sugars: p.sugarsG, salt: p.saltG, carbs: p.carbsG, protein: p.proteinG, fibre: p.fibreG });
const problemsOf = (kind: ProductKind, p: Panel) => normaliseLabel({ kind, basis: kind === "drink" ? "100ml" : "100g", ...labelOf(p) }).problems;
const itemsOf = (text: string) => (text ? parseIngredients(text).items.map((i) => i.text) : []);
const host = (u: string) => new URL(u).hostname.replace(/^www\./, "");
const list = (words: string[]) => new Intl.ListFormat("en", { type: "conjunction" }).format(words);

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const file = args[0];
  const url = process.env.DATABASE_URL;
  if (!file || file.startsWith("--") || !url) {
    console.error("Usage: DATABASE_URL=<db> npx tsx scripts/ops/apply-enhancements.ts <file.json> [--apply]");
    return 2;
  }
  const data = JSON.parse(readFileSync(file, "utf8")) as File;
  const h = await connect({ url });
  const db = h.db;
  const count: Record<string, number> = { changed: 0, same: 0, skipped: 0 };
  const did: Record<string, number> = {};
  const say = (k: string) => void (did[k] = (did[k] ?? 0) + 1);
  try {
    const categories = new Map((await db.select().from(schema.categories)).map((c) => [c.id, c]));
    for (const e of data.products) {
      const [p] = await db.select().from(schema.products).where(eq(schema.products.id, e.id)).limit(1);
      const [v] = p?.currentVersionId ? await db.select().from(schema.productVersions).where(eq(schema.productVersions.id, p.currentVersionId)).limit(1) : [];
      if (!p || !v || p.mergedIntoId || p.status !== "unverified") {
        count.skipped!++;
        console.log(`! ${e.no} ${e.name}: ${!p || !v ? "not in this catalogue" : p.mergedIntoId ? "merged" : p.status}`);
        continue;
      }
      const what: string[] = [];
      const notes: string[] = [];

      // Label values: only into empty fields, and only when the panel still adds up.
      const old = Object.fromEntries(PANEL.map((k) => [k, v[k]])) as Panel;
      let panel = { ...old };
      const fill = (values: Values | undefined) => (Object.keys(values ?? {}) as Key[]).filter((k) => panel[COLUMN[k]] === null).map((k) => ((panel[COLUMN[k]] = values![k]!), k));
      const borrowed = fill(e.borrowed);
      const fromWeb = fill(e.webValues);
      if (borrowed.length || fromWeb.length) {
        const fresh = problemsOf(v.kind, panel).filter((t) => !(v.problems ?? []).includes(t));
        if (fresh.length) {
          console.log(`  ${e.no} ${e.name}: values left out, they don't fit the record (${fresh.join(" ")})`);
          panel = { ...old };
          borrowed.length = 0;
          fromWeb.length = 0;
        }
      }
      if (borrowed.length) {
        what.push(`${borrowed.length} value${borrowed.length === 1 ? "" : "s"} from a matching record`);
        notes.push(`${list(borrowed.map((k) => WORD[k]))} taken on ${data.date} from another NutriLens record of the same product. Not read from this pack.`.replace(/^./, (c) => c.toUpperCase()));
        say("values from a matching record");
      }
      if (fromWeb.length) {
        what.push(`${fromWeb.length} value${fromWeb.length === 1 ? "" : "s"} from the web listing`);
        notes.push(`${list(fromWeb.map((k) => WORD[k]))} added on ${data.date}${e.ingredients?.source ? ` from ${host(e.ingredients.source)}` : ""}. Not read from this pack.`.replace(/^./, (c) => c.toUpperCase()));
        say("values from a web listing");
      }

      // "Per serving" figures that are really per 100 g.
      const per100 = !!e.per100 && v.labelBasis === "serving";
      if (per100) {
        what.push("per serving → per 100 g");
        notes.push(`The values were recorded as "per serving", but they are more than the pack holds, so they are shown per 100 g (${data.date}). Check the pack.`);
        say("per serving read as per 100 g");
      }

      // Ingredients: into an empty list, or over one that is itself only a usual recipe.
      const had = v.ingredientsText.trim();
      const ing = e.ingredients;
      const newList = !!ing && had !== ing.text && (!had || isTypicalRecipe(v.reviewNote));
      if (ing && newList) {
        what.push(`${had ? "better" : "new"} ingredient list${ing.typical ? " (usual recipe)" : ""}`);
        const from = ing.source ? ` from ${host(ing.source)}` : "";
        notes.push(
          ing.typical
            ? `Ingredients ${had ? "replaced" : "added"} on ${data.date}${from}: the usual recipe${ing.market ? ` (as sold in ${ing.market})` : " for this product"}, not read from this pack. The pack may list others, so check it.`
            : `Ingredients ${had ? "replaced" : "added"} on ${data.date}${from}. Not checked against the pack.`,
        );
        say(ing.typical ? "ingredient list (usual recipe)" : "ingredient list");
      }
      const ingredientsText = newList ? ing!.text : v.ingredientsText;

      const packSize = v.packSize ?? e.packSize ?? null;
      if (packSize !== v.packSize) (what.push(`pack size ${packSize}`), say("pack size from the name"));
      const brand = e.brand && e.brand !== v.brand ? e.brand : v.brand;
      if (brand !== v.brand) (what.push(`brand "${v.brand}" → "${brand}"`), say("brand"));
      const categoryId = e.categoryId && categories.has(e.categoryId) ? e.categoryId : v.categoryId;
      const moved = categoryId !== v.categoryId;
      const kind = moved && e.kindIfMoved ? e.kindIfMoved : v.kind;
      if (moved) (what.push(`${v.categoryId} → ${categoryId}${kind !== v.kind ? ` (${kind})` : ""}`), say(v.categoryId === "uncategorised" ? "category given" : "category corrected"));
      const manufacturer = p.manufacturer ?? e.manufacturer ?? null;
      if (manufacturer !== p.manufacturer) say("maker");
      const description = e.description ?? p.description ?? null;
      if (description !== p.description) say("description");
      const facts = manufacturer !== p.manufacturer || description !== p.description;

      if (!what.length && !facts) {
        count.same!++;
        continue;
      }
      count.changed!++;
      if (what.length) console.log(`~ ${e.no} ${brand} | ${v.name} | ${what.join("; ")}`);
      if (!apply) continue;

      const categoryName = categories.get(categoryId)?.name ?? "";
      await db.transaction(async (tx) => {
        if (what.length) {
          const { id: _id, versionNo, createdAt: _c, ...rest } = v;
          void _id;
          void _c;
          const gained = PANEL.filter((k) => old[k] === null && panel[k] !== null);
          const rewrite = gained.length > 0 || per100;
          const extra = { ...(v.extra ?? {}) };
          if (typeof extra.sodium_mg !== "number" && panel.saltG !== null && rewrite) extra.sodium_mg = Math.round((panel.saltG / 2.5) * 1000);
          const all = await tx.select({ n: schema.productVersions.versionNo }).from(schema.productVersions).where(eq(schema.productVersions.productId, p.id));
          const [nv] = await tx
            .insert(schema.productVersions)
            .values({
              ...rest, ...panel, brand, packSize, categoryId, kind, ingredientsText, extra,
              // The label is rewritten (per 100) only when the values or their basis changed.
              ...(rewrite ? { label: labelOf(panel), labelBasis: kind === "drink" ? (v.labelBasis === "100ml" ? ("100ml" as const) : ("100g" as const)) : ("100g" as const) } : {}),
              notes: [...v.notes, ...notes],
              completeness: completenessOf({
                name: v.name, brand, packSize, ingredients: itemsOf(ingredientsText), categoryId,
                nutr: { energy_kcal: panel.energyKcal, fat_g: panel.fatG, saturates_g: panel.saturatesG, sugars_g: panel.sugarsG, salt_g: panel.saltG },
              }),
              versionNo: Math.max(versionNo, ...all.map((r) => r.n)) + 1,
              baseVersionId: v.id, status: "live", needsSecondReview: false,
              // So the daily Foodinfo sync leaves it alone (as in add-curated.ts).
              source: v.source === "foodinfo" ? "import" : v.source,
              ...(newList ? { reviewNote: ing!.typical ? `${TYPICAL_RECIPE} ${data.list} (${data.date}), no. ${e.no}.` : isTypicalRecipe(v.reviewNote) ? null : v.reviewNote } : {}),
            })
            .returning({ id: schema.productVersions.id });
          await tx.update(schema.productVersions).set({ status: "superseded" }).where(eq(schema.productVersions.id, v.id));
          await tx
            .update(schema.products)
            .set({ currentVersionId: nv!.id, categoryId, updatedAt: new Date(), searchText: normalize(`${v.name} ${brand} ${categoryName}`).slice(0, 500) })
            .where(eq(schema.products.id, p.id));
        }
        if (facts) await tx.update(schema.products).set({ manufacturer, description, updatedAt: new Date() }).where(eq(schema.products.id, p.id));
        await tx.insert(schema.auditLog).values({ action: "catalogue.working_set_applied", actorId: null, target: `product:${p.id}`, metadata: { list: data.list, date: data.date, no: e.no, changes: what, facts } });
      });
    }
    console.log(`\n${apply ? "Done" : "Dry run"}: ${count.changed} records changed, ${count.same} already as the file says, ${count.skipped} skipped.`);
    for (const [k, n] of Object.entries(did).sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(4)}  ${k}`);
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
