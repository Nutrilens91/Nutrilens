/**
 * Puts back the products removed in the clean-up of 2026-11-26 (task list after Retest 4, A2),
 * with their original ids, from the export file. The product owner picks the scope:
 *
 *   --scope=all     every exported product (446)
 *   --scope=named   all but the uncategorised and junk-name records, which stay removed (E2)
 *   --scope=panel   "named", and only those with a complete nutrition panel
 *
 *   DATABASE_DIR=apps/web/.data/dev npx tsx scripts/ops/restore-products.ts                  (dry run: counts and checks)
 *   DATABASE_DIR=apps/web/.data/dev npx tsx scripts/ops/restore-products.ts --scope=named --apply
 *   DATABASE_URL=<db> npx tsx scripts/ops/restore-products.ts --scope=named --apply
 *   FILE=data/removed-products-2026-11-26.json  (the default)
 *
 * Restored products are recorded in restored_products, so a later run of the clean-up leaves them
 * alone, and those with no ingredient list appear in the pack-check list on Admin → Coverage (A4).
 * A restored product with no ingredient list is safe to show: allergy and diet checks say "Not
 * enough data" (the name and category checks still apply), and it is never offered as an option.
 *
 * Back up first, and stop the dev server when using DATABASE_DIR: PGlite allows one process at a
 * time. Restart the server afterwards: it caches products in memory.
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { connect, migrate } from "@nutrilens/db";
import {
  applyRestore,
  fullPanel,
  removalReason,
  restoreScope,
  type RemovalRow,
  type RestoreScope,
} from "../../apps/web/src/server/removed-products";

/** The products named in the task list (A1, A2): each must come back and pass the new rule. */
const NAMED: readonly [string, RegExp][] = [
  ["Faro water", /^faro table water$/i],
  ["Pure Life water", /pure life/i],
  ["Mamador oil", /mamador/i],
  ["Other oils", /\boil\b/i],
  ["Rice", /\brice\b/i],
  ["Nido", /\bnido\b/i],
  ["Hollandia evaporated milk", /hollandia (evap|slim)/i],
  ["Indomie Chicken Flavor", /indomie chicken/i],
  ["Maggi Star", /maggi star|star seasoning maggi/i],
  ["Golden Morn", /golden morn/i],
  ["Peanut Butter Creamy", /^peanut butter creamy$/i],
];

async function main(): Promise<number> {
  const file = process.env.FILE ?? "data/removed-products-2026-11-26.json";
  const rows = (JSON.parse(readFileSync(file, "utf8")) as { products: RemovalRow[] }).products;
  const scopeArg = process.argv.find((a) => a.startsWith("--scope="))?.slice("--scope=".length);
  const apply = process.argv.includes("--apply");
  if (scopeArg && !["all", "named", "panel"].includes(scopeArg)) {
    console.error("--scope must be all, named or panel.");
    return 2;
  }

  console.log(`${file}: ${rows.length} products.`);
  for (const s of ["all", "named", "panel"] as RestoreScope[]) console.log(`  --scope=${s}`.padEnd(18), restoreScope(rows, s).length);

  // A1: what the fixed rule would have done with these products.
  const reason = (r: RemovalRow) =>
    removalReason({ status: r.status, source: r.source, isDemo: false, categoryId: r.category, ingredientsText: r.ingredientsText, name: r.name, nutr: r.nutrition });
  const kept = rows.filter((r) => !reason(r));
  console.log(`\nThe fixed rule (A1) would keep ${kept.length} of them without a restore.`);

  console.log("\nNamed products: in scope named / panel, kept by the fixed rule:");
  const named = new Set(restoreScope(rows, "named").map((r) => r.id));
  const panel = new Set(restoreScope(rows, "panel").map((r) => r.id));
  for (const [label, re] of NAMED) {
    const these = rows.filter((r) => re.test(r.name) && (label !== "Other oils" || r.category === "cooking-oil") && (label !== "Rice" || r.category === "rice"));
    for (const r of these)
      console.log(
        `  ${label.padEnd(26)} ${r.name.slice(0, 40).padEnd(41)} ${named.has(r.id) ? "yes" : "NO "} / ${panel.has(r.id) ? "yes" : "NO "}  ${reason(r) ? `rule removes (${reason(r)}${fullPanel(r.nutrition) ? "" : ", no full panel"})` : "rule keeps"}`,
      );
    if (!these.length) console.log(`  ${label.padEnd(26)} (not in the file)`);
  }

  if (!apply) {
    console.log("\nDry run. Run again with --scope=<all|named|panel> --apply to restore.");
    return 0;
  }
  if (!scopeArg) {
    console.error("\n--apply needs --scope: the product owner picks it.");
    return 2;
  }
  const url = process.env.DATABASE_URL;
  const dataDir = process.env.DATABASE_DIR;
  if (!url && !dataDir) {
    console.error("Set DATABASE_URL (or DATABASE_DIR for a PGlite database).");
    return 2;
  }
  const chosen = restoreScope(rows, scopeArg as RestoreScope);
  const h = await connect({ url, dataDir });
  try {
    const ran = await migrate(h.db);
    if (ran.length) console.log(`Applied migrations: ${ran.join(", ")}`);
    const n = await applyRestore(h.db, chosen, basename(file));
    const noList = chosen.filter((r) => r.ingredientCount === 0).length;
    console.log(`\nRestored ${n} of ${chosen.length} (the rest were already back). ${noList} have no ingredient list: see Admin → Coverage, pack-check list.`);
    return 0;
  } finally {
    await h.close();
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
