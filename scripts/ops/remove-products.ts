/**
 * Catalogue clean-up of 2026-11-26 (fix list after Retest 1, "remove unverified and
 * ingredient-less products"). Rule, agreed with the product owner (apps/web/src/server/removed-products.ts):
 * a product stays when its ingredient list names at least 3 ingredients, or for single-ingredient
 * staples (rice, sugar, oil, pasta, flour, tomato paste, canned fish, water) any list at all.
 * Pack-checked and demo products always stay. Removed products are set to "rejected" and recorded
 * in removed_products (versions are immutable, so nothing is deleted); their barcodes are never
 * auto-imported again.
 *
 *   DATABASE_DIR=apps/web/.data/dev npx tsx scripts/ops/remove-products.ts            (dry run: counts only)
 *   DATABASE_DIR=apps/web/.data/dev npx tsx scripts/ops/remove-products.ts --export   (also writes the files)
 *   DATABASE_DIR=apps/web/.data/dev npx tsx scripts/ops/remove-products.ts --apply    (writes the files, then removes)
 *   DATABASE_URL=<db> npx tsx scripts/ops/remove-products.ts --apply
 *
 * The export (data/removed-products-<date>.json and .csv, outside every served folder) is the
 * to-do list for the pack-check sprint, sorted by demand. It holds product data and counts only.
 *
 * Back up first, and stop the dev server when using DATABASE_DIR: PGlite allows one process at a time.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connect, migrate } from "@nutrilens/db";
import { applyRemoval, planRemoval, type RemovalRow } from "../../apps/web/src/server/removed-products";

const COLUMNS: (keyof RemovalRow)[] = [
  "id", "barcode", "name", "brand", "category", "source", "status", "trust", "countries", "nafdac", "ingredientsText",
  "ingredientCount", "mayContain", "nutrition", "labelBasis", "servingSize", "packSize", "lastCheckedAt", "reason",
  "demand", "scans", "saves", "logs",
];

function csvCell(v: unknown): string {
  const s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function main(): Promise<number> {
  const url = process.env.DATABASE_URL;
  const dataDir = process.env.DATABASE_DIR;
  if (!url && !dataDir) {
    console.error("Set DATABASE_URL (or DATABASE_DIR for a PGlite database).");
    return 2;
  }
  const apply = process.argv.includes("--apply");
  const doExport = apply || process.argv.includes("--export");
  const date = new Date().toISOString().slice(0, 10);
  const outDir = process.env.EXPORT_DIR ?? "data";
  const base = `removed-products-${date}`;

  const h = await connect({ url, dataDir });
  try {
    const plan = await planRemoval(h.db);
    const reasons: Record<string, number> = {};
    for (const r of plan.remove) reasons[r.reason] = (reasons[r.reason] ?? 0) + 1;
    console.log(`Products: ${plan.total}. To remove: ${plan.remove.length}. Kept: ${plan.total - plan.remove.length}.`);
    console.log("By reason:", reasons);
    console.log("\ncategory".padEnd(26), "total remove left");
    const empty: string[] = [];
    for (const [k, c] of Object.entries(plan.byCategory).sort((a, b) => b[1].total - a[1].total)) {
      const left = c.total - c.remove;
      console.log(k.padEnd(25), String(c.total).padStart(5), String(c.remove).padStart(6), String(left).padStart(4), left === 0 ? " EMPTY" : "");
      if (left === 0) empty.push(k);
    }
    console.log(`\nCategories left empty: ${empty.length} of ${Object.keys(plan.byCategory).length}${empty.length ? ` (${empty.join(", ")})` : ""}`);
    const touched = plan.remove.filter((r) => r.scans || r.saves || r.logs);
    console.log(`Removed products with user history: ${touched.length} (scans ${sum(touched, "scans")}, saves ${sum(touched, "saves")}, logs ${sum(touched, "logs")}). Their rows are kept.`);

    if (!doExport) {
      console.log("\nDry run. Run again with --export to write the files, or --apply to export and remove.");
      return 0;
    }
    mkdirSync(outDir, { recursive: true });
    const json = join(outDir, `${base}.json`);
    const csv = join(outDir, `${base}.csv`);
    writeFileSync(json, JSON.stringify({ createdAt: new Date().toISOString(), count: plan.remove.length, products: plan.remove }, null, 2));
    writeFileSync(csv, [COLUMNS.join(","), ...plan.remove.map((r) => COLUMNS.map((c) => csvCell(r[c])).join(","))].join("\r\n") + "\r\n");
    console.log(`\nWrote ${json} and ${csv}.`);

    if (!apply) return 0;
    // removed_products comes with migration 0017; applied migrations are skipped.
    const ran = await migrate(h.db);
    if (ran.length) console.log(`Applied migrations: ${ran.join(", ")}`);
    const n = await applyRemoval(h.db, plan.remove.map((r) => r.id), `${base}.json`);
    console.log(`Removed ${n} products from the catalogue.`);
    return 0;
  } finally {
    await h.close();
  }
}

function sum(rows: RemovalRow[], k: "scans" | "saves" | "logs"): number {
  return rows.reduce((a, r) => a + r[k], 0);
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
