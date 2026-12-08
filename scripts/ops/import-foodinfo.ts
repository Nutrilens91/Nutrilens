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
 *   npm run catalogue:import-foodinfo -w @nutrilens/web -- --probe   (first run with a new key: 2 requests + 1 lookup)
 *   npm run catalogue:import-foodinfo -w @nutrilens/web -- --barcodes 6154000052051,6151100031013
 *   npm run catalogue:import-foodinfo -w @nutrilens/web -- --file barcodes.txt
 *   npm run catalogue:import-foodinfo -w @nutrilens/web -- --brand Indomie --max 20
 *   (also --search <words>, --manufacturer <name>, --category <name>, --country Nigeria)
 *   npm run catalogue:import-foodinfo -w @nutrilens/web -- --sync   (today's batch of 100 now; --page N for one page)
 *
 * --sync is what the server does once a day by itself (daily.foodinfo_sync): one page of
 * Foodinfo's list, new products added and ours brought in line with theirs, for 1 request and
 * no lookups. With FOODINFO_MADE_IN=Nigeria (the server reads it too) only products made there are added.
 *
 * Requests are spaced to FOODINFO_PER_MINUTE (default 15, the free tier). After a 429 the script
 * waits a minute and tries that call once more.
 *
 * Set DATABASE_URL (or DATABASE_DIR for PGlite; stop `npm run dev` first). Run `npm run db:migrate` first.
 */
import { readFileSync } from "node:fs";
import { connect, inArray, schema, type Db } from "@nutrilens/db";
import { parseBarcode } from "@nutrilens/rules";
import {
  foodinfoBudget,
  foodinfoRaw,
  foodinfoSettings,
  importFoodinfoBarcode,
  listFoodinfoListedBarcodes,
  type FoodinfoFilter,
  type FoodinfoSettings,
} from "../../apps/web/src/server/foodinfo";
import { foodinfoBarcodes, mapFoodinfoProduct } from "../../apps/web/src/server/foodinfo-map";
import { syncFoodinfoPage } from "../../apps/web/src/server/foodinfo-sync";

const FILTERS: FoodinfoFilter[] = ["search", "brand", "manufacturer", "category", "country"];
const MAX_PAGES = 10;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs API calls no faster than the plan allows; one retry after a minute on "busy" (429). */
function paced(perMinute: number) {
  const gap = Math.ceil(60_000 / perMinute);
  let last = 0;
  return async <T>(call: () => Promise<T>): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      const wait = last + gap - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
      const r = await call();
      const busy = r === "busy" || (r && typeof r === "object" && (r as { result?: unknown }).result === "busy");
      if (!busy || attempt > 0) return r;
      console.warn("Foodinfo says too many requests a minute; waiting 60 s.");
      await sleep(60_000);
    }
  };
}

/** Top-level keys and their types, so a reply can be compared with docs › Response Schema. */
function shape(v: unknown): Record<string, string> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return { "(value)": Array.isArray(v) ? `array(${v.length})` : typeof v };
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, Array.isArray(x) ? `array(${x.length})` : x === null ? "null" : typeof x]));
}

/**
 * Checks a new key end to end: one list page and one product, decrypted. Shows whether list
 * items carry full label data (if so, a licensed bulk import costs 1 request per 100 products
 * instead of 1 lookup each) and whether our mapping reads the live product.
 */
async function probe(db: Db, s: FoodinfoSettings, run: ReturnType<typeof paced>): Promise<number> {
  const list = await run(() => foodinfoRaw(db, "/products?page=1&limit=2", false, s));
  if (typeof list === "string") {
    console.error(`GET /products: ${list}.`);
    return 1;
  }
  const items = Array.isArray(list) ? list : (["products", "results", "items", "data", "docs"].map((k) => (list as Record<string, unknown>)[k]).find(Array.isArray) as unknown[] | undefined) ?? [];
  console.log("GET /products?limit=2 reply:", shape(list));
  console.log("First list item:", shape(items[0]));
  const gtin = foodinfoBarcodes(list)[0];
  if (!gtin) {
    console.error("No usable barcode in the list reply; paste the shapes above to whoever maintains foodinfo-map.ts.");
    return 1;
  }
  const one = await run(() => foodinfoRaw(db, `/products/${gtin}`, true, s));
  if (typeof one === "string") {
    console.error(`GET /products/${gtin}: ${one}.`);
    return 1;
  }
  console.log(`GET /products/${gtin} reply:`, shape(one));
  const mapped = mapFoodinfoProduct(one);
  console.log(
    mapped
      ? `Mapped: "${mapped.name}" (${mapped.brand}), category ${mapped.categoryId}, basis ${mapped.basis}, ` +
          `${Object.values(mapped.label).filter((x) => x !== null).length} label values, ingredients ${mapped.ingredientsText ? "yes" : "no"}.`
      : "Mapping FAILED on the live reply; foodinfo-map.ts needs updating.",
  );
  return mapped ? 0 : 1;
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
    const run = paced(s.perMinute);
    if (process.argv.includes("--probe")) return await probe(h.db, s, run);
    if (process.argv.includes("--sync")) {
      // What the server does once a day by itself: one page of 100, in turn (or --page N).
      const page = Number(arg("page"));
      const r = await run(() => syncFoodinfoPage(h.db, s, Number.isInteger(page) && page > 0 ? page : undefined));
      if (r.result !== "ok") {
        console.error(`Foodinfo page ${r.page}: ${r.result}.`);
        return 1;
      }
      console.log(
        `Page ${r.page}: ${r.listed} products. ${r.added} added, ${r.updated} brought up to date, ${r.unchanged} already the same, ` +
          `${r.kept} left as they are (staff-edited, reviewed or from another source), ${r.skipped} not usable. ${r.images} pictures set. Next page: ${r.nextPage}.`,
      );
      if (s.madeIn) console.log(`Only products made in ${s.madeIn} are added (FOODINFO_MADE_IN): ${r.leftOut} new ones were left out.`);
      return 0;
    }

    const max = Math.max(1, Math.min(Number(arg("max") ?? 20) || 20, budget.lookups));
    let wanted: string[] = [];
    // Foodinfo files some barcodes as a 12-digit UPC or with a leading 0, and only answers to
    // that exact form: remember how each one was listed (or typed) and ask with that.
    const askAs = new Map<string, string>();
    const list = arg("barcodes") ?? (arg("file") ? readFileSync(arg("file")!, "utf8") : "");
    if (list) {
      for (const raw of list.split(/[\s,;]+/).filter(Boolean)) {
        const b = parseBarcode(raw);
        if (b.ok) {
          wanted.push(b.gtin);
          if (/^\d{8,14}$/.test(raw)) askAs.set(b.gtin, raw);
        } else console.warn(`Skipped ${raw}: not a valid barcode.`);
      }
    } else {
      const filter = FILTERS.find((f) => arg(f) !== undefined);
      if (!filter) {
        console.error(`Give --barcodes, --file or one of ${FILTERS.map((f) => `--${f}`).join(", ")}.`);
        return 2;
      }
      const value = arg(filter)!;
      for (let page = 1; page <= MAX_PAGES && wanted.length < max * 3; page++) {
        const r = await run(() => listFoodinfoListedBarcodes(h.db, filter, value, page, s));
        if (typeof r === "string") {
          console.error(`Foodinfo ${filter} "${value}" page ${page}: ${r}.`);
          break;
        }
        if (!r.length) break;
        for (const o of r) {
          wanted.push(o.gtin);
          askAs.set(o.gtin, o.listed);
        }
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
      const r = await run(() => importFoodinfoBarcode(h.db, gtin, s, askAs.get(gtin)));
      tally[r.result] = (tally[r.result] ?? 0) + 1;
      console.log(`  ${gtin}: ${r.result}${"productId" in r ? ` (${r.productId})` : ""}`);
      if (r.result === "budget") {
        console.warn("Monthly Foodinfo budget used up; stopping.");
        break;
      }
      if (r.result === "busy") {
        console.warn("Still rate-limited after waiting; stopping. Check FOODINFO_PER_MINUTE matches your plan.");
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
