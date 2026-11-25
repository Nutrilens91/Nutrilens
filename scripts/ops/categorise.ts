/**
 * Files uncategorised products from their names (apps/web/src/server/categorise.ts).
 *
 *   DATABASE_URL=<db> npm run catalogue:categorise -w @nutrilens/web                 # report only
 *   DATABASE_URL=<db> npm run catalogue:categorise -w @nutrilens/web -- --apply
 *   DATABASE_DIR="$PWD/apps/web/.data/dev" …                                         # PGlite; stop `npm run dev` first
 *
 * The report shows, first, how the rules do on products that already have a category (the
 * check that they can be trusted), then where each uncategorised product would go, which ones
 * are recognised but not filed (alcohol, baby food, non-food…) and which are left for staff.
 * Add --list for every product name.
 *
 * --apply files UNVERIFIED products only, each as a new version with a note saying the category
 * came from the name. It also moves the products a person has reviewed (CORRECTIONS in
 * categorise.ts): those may be verified in bulk from Open Food Facts data, never verified by
 * staff. Run the recommendation audit afterwards to see what it changed.
 */
import { connect, eq, inArray, schema } from "@nutrilens/db";
import { categorise } from "../../apps/web/src/server/categorise";
import { applyCategories, applyCorrections, planCategories, planCorrections, removeNonFood } from "../../apps/web/src/server/categorise-apply";
import { SNAPSHOTS } from "../../apps/web/src/server/popular-seed";

async function main(): Promise<number> {
  const url = process.env.DATABASE_URL;
  const dataDir = process.env.DATABASE_DIR;
  if (!url && !dataDir) {
    console.error("Set DATABASE_URL (or DATABASE_DIR for a PGlite copy).");
    return 2;
  }
  const apply = process.argv.includes("--apply");
  const list = process.argv.includes("--list");
  // Open Food Facts tags aren't kept in the database: the local snapshots have them for many barcodes.
  const offTags = new Map<string, readonly string[]>();
  for (const s of SNAPSHOTS)
    for (const e of s.products) {
      const t = (e.product as { categories_tags?: unknown }).categories_tags;
      if (Array.isArray(t) && t.length && !offTags.has(e.gtin)) offTags.set(e.gtin, t.filter((x): x is string => typeof x === "string"));
    }

  const h = await connect({ url, dataDir });
  try {
    // 1. The check: names of products that already have a category, guessed from the name alone.
    const filed = await h.db
      .select({ name: schema.productVersions.name, barcode: schema.products.barcode, categoryId: schema.productVersions.categoryId, status: schema.products.status })
      .from(schema.products)
      .innerJoin(schema.productVersions, eq(schema.productVersions.id, schema.products.currentVersionId))
      .where(inArray(schema.products.status, ["verified", "unverified"]));
    let right = 0;
    let none = 0;
    const differ: string[] = [];
    for (const f of filed.filter((x) => x.categoryId !== "uncategorised")) {
      // A filing someone reviewed (CORRECTIONS) is the answer for that barcode, whatever the name says.
      const g = categorise({ name: f.name, barcode: f.barcode });
      if (!g) none++;
      else if (g.categoryId === f.categoryId) right++;
      else differ.push(`${f.name} — filed ${f.categoryId}${f.status === "verified" ? " (verified)" : ""}, rules say ${g.categoryId ?? `not filed: ${g.reason}`}`);
    }
    console.log(`Check against ${right + none + differ.length} products that have a category: the rules agree on ${right}, differ on ${differ.length}, have no guess for ${none}.`);
    console.log(`Agreement where the rules guess: ${right + differ.length ? Math.round((100 * right) / (right + differ.length)) : 0}%. Read the differences: some are the rules being wrong, some the filing.`);
    for (const d of differ) console.log(`  ${d}`);

    // 2. The plan.
    const plan = await planCategories(h.db, offTags);
    const placed = new Map<string, string[]>();
    const notFiled = new Map<string, string[]>();
    const unknown: string[] = [];
    let kinds = 0;
    for (const p of plan) {
      if (!p.guess) unknown.push(p.name);
      else if (p.guess.categoryId === null) notFiled.set(p.guess.reason, [...(notFiled.get(p.guess.reason) ?? []), p.name]);
      else {
        placed.set(p.guess.categoryId, [...(placed.get(p.guess.categoryId) ?? []), p.name]);
        if (p.guess.kind && p.guess.kind !== p.from.kind) kinds++;
      }
    }
    const count = (m: Map<string, string[]>) => [...m.values()].reduce((t, v) => t + v.length, 0);
    console.log(`\n${plan.length} unverified products have no category: ${count(placed)} can be filed, ${count(notFiled)} are recognised but not filed, ${unknown.length} are left for staff.`);
    console.log(`${kinds} of those to file were imported as food but are drinks: they will be scored per 100 ml.`);
    console.log("\nTo file:");
    for (const [c, v] of [...placed].sort((a, b) => b[1].length - a[1].length)) console.log(`  ${c.padEnd(18)} ${String(v.length).padStart(3)}${list ? `  ${v.join(" | ")}` : ""}`);
    console.log("\nRecognised, not filed (no category for them; some shouldn't be in a food catalogue at all):");
    for (const [c, v] of [...notFiled].sort((a, b) => b[1].length - a[1].length)) console.log(`  ${c.padEnd(26)} ${String(v.length).padStart(3)}${list ? `  ${v.join(" | ")}` : ""}`);
    if (list) console.log(`\nLeft for staff (${unknown.length}): ${unknown.join(" | ")}`);

    // 3. Reviewed corrections to products that are filed in the wrong place.
    const fixes = await planCorrections(h.db);
    console.log(`\nReviewed corrections to make: ${fixes.length}`);
    for (const f of fixes) console.log(`  ${f.name}${f.verified ? " (verified)" : ""}: ${f.from} -> ${f.to} (${f.why})${f.blocked ? `  NOT MOVED: ${f.blocked}` : ""}`);

    if (!apply) {
      console.log("\nNothing was changed. Add --apply to file them (and --list to see every name).");
      return 0;
    }
    const done = await applyCategories(h.db, plan);
    if (done.length) await h.db.insert(schema.auditLog).values({ action: "catalogue.categorised_bulk", actorId: null, target: "catalogue", metadata: { filed: done.length, of: plan.length } });
    const gone = await removeNonFood(h.db, plan);
    if (gone.length) await h.db.insert(schema.auditLog).values({ action: "catalogue.non_food_removed_bulk", actorId: null, target: "catalogue", metadata: { removed: gone } });
    console.log(`Took ${gone.length} non-food products out of the catalogue.`);
    const moved = await applyCorrections(h.db, fixes);
    if (moved.length) await h.db.insert(schema.auditLog).values({ action: "catalogue.category_corrected_bulk", actorId: null, target: "catalogue", metadata: { moved, of: fixes.length } });
    console.log(`\nFiled ${done.length} products and corrected ${moved.length}. Run catalogue:recommendation-audit to see the effect.`);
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
