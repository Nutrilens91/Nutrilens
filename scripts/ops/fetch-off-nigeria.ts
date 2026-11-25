/**
 * Builds apps/web/src/server/nigeria-products.json: a snapshot of Open Food Facts products
 * sold or made in Nigeria, including incomplete ones (some have only a name). Re-run it to
 * refresh the snapshot, then seed with `npm run catalogue:seed-popular -w @nutrilens/web`
 * or the "Seed snapshots" button on /admin/off.
 *
 *   npm run catalogue:fetch-nigeria -w @nutrilens/web
 *
 * Candidates come from Open Food Facts' search service:
 *   1. products tagged as sold in Nigeria (countries_tags en:nigeria),
 *   2. barcodes with Nigeria's GS1 prefix 615 (made by Nigerian GS1 members),
 *   3. brands common on Nigerian shelves (see BRANDS).
 * Each candidate's full record is then fetched from the product API, about 85 a minute,
 * under OFF's limit of 100 product reads a minute. Only barcodes and public product data
 * are sent or received; no personal data.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseBarcode } from "@nutrilens/rules";
import { mapOffProduct, OFF_FIELDS } from "../../apps/web/src/server/off-map";

const SEARCH = "https://search.openfoodfacts.org/search";
const API = "https://world.openfoodfacts.org/api/v2/product";
const UA = "NutriLens/0.1 (packaged-food lookup; Nigeria)";
const OUT = resolve(__dirname, "../../apps/web/src/server/nigeria-products.json");
const FIELDS = `${OFF_FIELDS},generic_name,generic_name_en,countries_tags,completeness`;

/**
 * OFF brand tags. LOCAL brands are sold almost only in Nigeria, so they are taken worldwide
 * (they rarely get a country tag). MARKET brands are international, so only their
 * Nigeria-tagged products are taken.
 */
const LOCAL_BRANDS = [
  "dangote", "golden-penny", "honeywell", "mama-gold", "chivita", "hollandia", "viju", "three-crowns", "loya", "dano", "power-oil",
  "devon-king-s", "gino", "tasty-tom", "nasco", "beloxxi", "la-casera", "lacasera", "bigi", "fearless", "maltina", "hi-malt",
  "nutri-c", "cowbell", "onga", "royal-stock", "mr-chef", "dufil", "minimie", "golden-morn", "big-bull", "caprice", "mama-s-pride",
  "royal-umbrella", "mamador", "crown-flour", "ola-ola", "pure-bliss", "fan-milk", "fanyogo", "checkers", "dufil-prima",
];
const MARKET_BRANDS = [
  "indomie", "peak", "gala", "malta-guinness", "amstel-malta", "milo", "bournvita", "cadbury", "knorr", "maggi", "frutta",
  "five-alive", "fanta", "coca-cola", "pepsi", "7up", "mirinda", "sprite", "eva", "nestle", "aquafina", "titus", "geisha",
  "uncle-ben-s", "mcvities", "nabisco", "bama", "heinz", "nestle-pure-life", "kellogg-s", "lipton", "top-tea", "nescafe", "ribena",
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getJson(url: string, tries = 4): Promise<unknown> {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
      if (res.status === 404) return null;
      if (res.ok) return await res.json();
      if (res.status !== 429 && res.status < 500) return null;
    } catch {
      /* retry */
    }
    await sleep(5000 * (i + 1));
  }
  return null;
}

async function searchCodes(q: string, max = 2000): Promise<string[]> {
  const codes: string[] = [];
  for (let page = 1; codes.length < max; page++) {
    const body = (await getJson(`${SEARCH}?q=${encodeURIComponent(q)}&page_size=100&page=${page}&fields=code`)) as { hits?: { code?: string }[]; page_count?: number } | null;
    const hits = body?.hits ?? [];
    for (const h of hits) if (typeof h.code === "string") codes.push(h.code);
    if (!hits.length || page >= (body?.page_count ?? 0)) break;
    await sleep(1500);
  }
  return codes;
}

async function main() {
  const why = new Map<string, string>();
  const add = (codes: string[], reason: string) => {
    for (const c of codes) {
      const p = parseBarcode(c);
      // In-store codes (prefix 2) only identify a product inside one shop.
      if (p.ok && !/^0?2/.test(p.gtin) && !why.has(p.gtin)) why.set(p.gtin, reason);
    }
  };
  add(await searchCodes('countries_tags:"en:nigeria"'), "tagged Nigeria");
  console.log(`tagged Nigeria: ${why.size}`);
  add(await searchCodes("code:615*"), "GS1 prefix 615");
  console.log(`+ prefix 615: ${why.size}`);
  for (const b of MARKET_BRANDS) {
    add(await searchCodes(`brands_tags:"${b}" AND countries_tags:"en:nigeria"`, 300), `brand ${b}`);
    await sleep(1000);
  }
  for (const b of LOCAL_BRANDS) {
    // A brand tag shared with a big foreign brand would flood in unrelated products: cap it.
    const all = await searchCodes(`brands_tags:"${b}"`, 151);
    if (all.length <= 150) add(all, `brand ${b}`);
    else console.log(`skipped brand ${b} worldwide (${all.length}+ products; probably a different brand abroad)`);
    await sleep(1000);
  }
  console.log(`candidates: ${why.size}`);

  const products: unknown[] = [];
  let nameless = 0;
  let gone = 0;
  let n = 0;
  for (const [gtin, reason] of why) {
    n++;
    const body = (await getJson(`${API}/${gtin}.json?fields=${FIELDS}`)) as { status?: number; product?: Record<string, unknown> } | null;
    await sleep(700);
    if (!body || body.status !== 1 || !body.product) {
      gone++;
      continue;
    }
    const p = { ...body.product };
    // Incomplete records are kept: a product with only a generic name still helps search.
    if (!p.product_name && !p.product_name_en) {
      const generic = p.generic_name_en || p.generic_name;
      if (typeof generic === "string" && generic.trim()) p.product_name = generic;
    }
    delete p.generic_name;
    delete p.generic_name_en;
    if (!mapOffProduct(gtin, { status: 1, product: p })) {
      nameless++;
      continue;
    }
    products.push({ gtin, reason, product: p });
    if (n % 50 === 0) console.log(`${n}/${why.size} fetched, ${products.length} kept`);
  }

  const snapshot = {
    fetchedAt: new Date().toISOString().slice(0, 10),
    source: "Open Food Facts (https://world.openfoodfacts.org), product pages linked per item",
    licence: "Open Database Licence (ODbL) 1.0; product data © Open Food Facts contributors",
    query: "countries_tags en:nigeria, GS1 prefix 615, and brands common in Nigeria (scripts/ops/fetch-off-nigeria.ts)",
    products,
  };
  writeFileSync(OUT, `${JSON.stringify(snapshot, null, 1)}\n`);
  console.log(`kept ${products.length} of ${why.size} (no name: ${nameless}, not retrievable: ${gone}) → ${OUT}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
