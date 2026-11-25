/**
 * Imports Nigerian products from the Foodinfo API (hellofoodinfo.com) into the catalogue, as
 * unverified products with Foodinfo attribution. Staff then check and verify them in /admin.
 *
 * Needs FOODINFO_API_KEY, FOODINFO_ENCRYPTION_KEY and FOODINFO_LICENSED=1 (only once Foodinfo
 * has confirmed in writing that your plan allows storing and showing its data in NutriLens).
 * Their terms forbid scraping or bulk-downloading the whole database: this script fetches named
 * barcodes, or the results of one search or filter, one product at a time, within the monthly
 * budget (FOODINFO_MONTHLY_LOOKUPS, default 100 = free tier). Barcodes already in the
 * catalogue are skipped without spending a lookup.
 *
 *   npm run catalogue:import-foodinfo -w @nutrilens/web -- --status
 *   npm run catalogue:import-foodinfo -w @nutrilens/web -- --barcodes 6154000052051,6151100031013
 *   npm run catalogue:import-foodinfo -w @nutrilens/web -- --file barcodes.txt
 *   npm run catalogue:import-foodinfo -w @nutrilens/web -- --brand Indomie --max 20
 *   (also --search <words>, --manufacturer <name>, --category <name>, --country Nigeria)
 *
 * Set DATABASE_URL (or DATABASE_DIR for PGlite; stop `npm run dev` first). Run `npm run db:migrate` first.
 */
import { readFileSync } from "node:fs";
import { connect, inArray, schema } from "@nutrilens/db";
import { parseBarcode } from "@nutrilens/rules";
import { foodinfoBudget, foodinfoSettings, importFoodinfoBarcode, listFoodinfoBarcodes, type FoodinfoFilter } from "../../apps/web/src/server/foodinfo";

const FILTERS: FoodinfoFilter[] = ["search", "brand", "manufacturer", "category", "country"];
const MAX_PAGES = 10;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<number> {
  const s = foodinfoSettings();
  if (!s.enabled) {
    console.error(`Foodinfo is off. ${s.reason}`);
    return 2;
  }
  const url = process.env.DATABASE_URL;
  const dataDir = process.env.DATABASE_DIR;
  if (!url && !dataDir) {
    console.error("Set DATABASE_URL (or DATABASE_DIR for a PGlite copy).");
    return 2;
  }
  const h = await connect({ url, dataDir });
  try {
    const budget = await foodinfoBudget(h.db, s);
    console.log(`Budget left this month: ${budget.lookups} product lookups, ${budget.requests} requests.`);
    if (process.argv.includes("--status")) return 0;

    const max = Math.max(1, Math.min(Number(arg("max") ?? 20) || 20, budget.lookups));
    let wanted: string[] = [];
    const list = arg("barcodes") ?? (arg("file") ? readFileSync(arg("file")!, "utf8") : "");
    if (list) {
      for (const raw of list.split(/[\s,;]+/).filter(Boolean)) {
        const b = parseBarcode(raw);
        if (b.ok) wanted.push(b.gtin);
        else console.warn(`Skipped ${raw}: not a valid barcode.`);
      }
    } else {
      const filter = FILTERS.find((f) => arg(f) !== undefined);
      if (!filter) {
        console.error(`Give --barcodes, --file or one of ${FILTERS.map((f) => `--${f}`).join(", ")}.`);
        return 2;
      }
      const value = arg(filter)!;
      for (let page = 1; page <= MAX_PAGES && wanted.length < max * 3; page++) {
        const r = await listFoodinfoBarcodes(h.db, filter, value, page, s);
        if (typeof r === "string") {
          console.error(`Foodinfo ${filter} "${value}" page ${page}: ${r}.`);
          break;
        }
        if (!r.length) break;
        wanted.push(...r);
      }
    }
    wanted = [...new Set(wanted)];

    // Skip what we already have before spending any lookups.
    const have = new Set<string>();
    for (let i = 0; i < wanted.length; i += 500) {
      const rows = await h.db.select({ b: schema.products.barcode }).from(schema.products).where(inArray(schema.products.barcode, wanted.slice(i, i + 500)));
      for (const r of rows) if (r.b) have.add(r.b);
    }
    const todo = wanted.filter((b) => !have.has(b)).slice(0, max);
    console.log(`${wanted.length} barcodes; ${have.size} already in the catalogue; importing ${todo.length}.`);

    const tally: Record<string, number> = {};
    for (const gtin of todo) {
      const r = await importFoodinfoBarcode(h.db, gtin, s);
      tally[r.result] = (tally[r.result] ?? 0) + 1;
      console.log(`  ${gtin}: ${r.result}${"productId" in r ? ` (${r.productId})` : ""}`);
      if (r.result === "budget") {
        console.warn("Monthly Foodinfo budget used up; stopping.");
        break;
      }
    }
    console.log(`Done: ${Object.entries(tally).map(([k, v]) => `${v} ${k}`).join(", ") || "nothing to do"}.`);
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
