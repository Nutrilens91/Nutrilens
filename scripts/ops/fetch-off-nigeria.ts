/**
 * Builds apps/web/src/server/nigeria-products.json: a snapshot of Open Food Facts products
 * sold or made in Nigeria, including incomplete ones (some have only a name). Re-run it to
 * refresh the snapshot, then seed with `npm run catalogue:seed-popular -w @nutrilens/web`
 * or the "Seed snapshots" button on /admin/off.
 *
 *   npm run catalogue:fetch-nigeria -w @nutrilens/web             (rebuild the whole snapshot)
 *   npm run catalogue:fetch-nigeria -w @nutrilens/web -- --add    (keep it, add what OFF has gained)
 *
 * --add is the routine refresh: entries already in the snapshot are left as they are (so nothing
 * is re-read or lost when OFF drops a record), and a new one is taken only when it is a food with
 * a real name and enough of the label to stay under the clean-up rule (removed-products.ts).
 *
 * Candidates come from Open Food Facts' search service:
 *   1. products tagged as sold in Nigeria (countries en:nigeria),
 *   2. barcodes with Nigeria's GS1 prefix 615 (made by Nigerian GS1 members),
 *   3. brands sold almost only in Nigeria, searched by name (see LOCAL_BRANDS).
 * Each candidate's full record is then fetched from the product API, about 85 a minute,
 * under OFF's limit of 100 product reads a minute. Only barcodes and public product data
 * are sent or received; no personal data.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseBarcode } from "@nutrilens/rules";
import { isJunkName } from "../../apps/web/src/lib/catalogue-quality";
import { mapOffProduct, OFF_FIELDS } from "../../apps/web/src/server/off-map";
import { removalReason } from "../../apps/web/src/server/removed-products";

const SEARCH = "https://search.openfoodfacts.org/search";
const API = "https://world.openfoodfacts.org/api/v2/product";
const UA = "NutriLens/0.1 (packaged-food lookup; Nigeria)";
const OUT = resolve(__dirname, "../../apps/web/src/server/nigeria-products.json");
const FIELDS = `${OFF_FIELDS},generic_name,generic_name_en,countries_tags,completeness`;

/**
 * Brands sold almost only in Nigeria, as written on the pack. Their products rarely carry a
 * country tag, so they are searched by name, worldwide, and a hit is kept only when its brand or
 * name says the brand. International brands (Indomie, Peak, Milo, Maggi…) aren't listed: only
 * their Nigerian records are wanted, and the Nigeria tag and the 615 prefix already find those.
 */
const LOCAL_BRANDS = [
  "dangote", "golden penny", "honeywell", "mama gold", "chivita", "hollandia", "viju", "three crowns", "loya", "dano", "power oil",
  "devon king's", "gino", "tasty tom", "nasco", "beloxxi", "la casera", "bigi", "fearless", "maltina", "hi-malt",
  "nutri-c", "cowbell", "onga", "royal stock", "mr chef", "dufil", "minimie", "golden morn", "big bull", "caprice", "mama's pride",
  "royal umbrella", "mamador", "crown flour", "ola-ola", "pure bliss", "fan milk", "fanyogo", "checkers", "dufil prima",
  // Everyday staples the catalogue was thin on (spaghetti, macaroni, noodles, semolina, tomato paste).
  "auntie b", "crown premium", "mimee", "supreme noodles", "tummy tummy", "golden terra", "sunola", "semovita",
  "tomato king", "de rica", "derica", "laziz", "nutzy", "aquarina", "malta guinness", "dubic malt", "oxford cabin", "haansbro",
];

const MEAL_PREP = /^(?:fuel ?your ?body|fyb|goodyfoody)$/i;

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

type Hit = { code: string; name: string; brands: string };

async function search(q: string, max = 3000): Promise<Hit[]> {
  const out: Hit[] = [];
  for (let page = 1; out.length < max; page++) {
    const body = (await getJson(`${SEARCH}?q=${encodeURIComponent(q)}&page_size=100&page=${page}&fields=code,product_name,product_name_en,brands`)) as
      | { hits?: { code?: string; product_name?: string; product_name_en?: string; brands?: unknown }[]; page_count?: number; errors?: unknown }
      | null;
    // The service renames its fields now and then (countries_tags became countries): say so, don't return nothing.
    if (!body || body.errors) throw new Error(`Open Food Facts search refused "${q}": ${JSON.stringify(body?.errors ?? "no answer").slice(0, 300)}`);
    const hits = body.hits ?? [];
    for (const h of hits)
      if (typeof h.code === "string")
        out.push({ code: h.code, name: h.product_name_en || h.product_name || "", brands: Array.isArray(h.brands) ? h.brands.filter((b) => typeof b === "string").join(" ") : "" });
    if (!hits.length || page >= (body.page_count ?? 0)) break;
    await sleep(1500);
  }
  return out;
}

const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

async function main() {
  const addOnly = process.argv.includes("--add");
  const today = new Date().toISOString().slice(0, 10);
  const kept: { gtin: string }[] = addOnly ? (JSON.parse(readFileSync(OUT, "utf8")) as { products: { gtin: string }[] }).products : [];
  const have = new Set(kept.map((p) => p.gtin));
  const why = new Map<string, string>();
  const add = (hits: Hit[], reason: string) => {
    for (const h of hits) {
      const p = parseBarcode(h.code);
      // In-store codes (prefix 2) only identify a product inside one shop.
      if (!p.ok || /^0?2/.test(p.gtin) || why.has(p.gtin) || have.has(p.gtin)) continue;
      // A routine refresh doesn't read records that have no name to show.
      if (addOnly && !h.name.trim()) continue;
      why.set(p.gtin, reason);
    }
  };
  add(await search('countries:"en:nigeria"'), "tagged Nigeria");
  console.log(`tagged Nigeria: ${why.size}`);
  add(await search("code:615*"), "GS1 prefix 615");
  console.log(`+ prefix 615: ${why.size}`);
  for (const b of LOCAL_BRANDS) {
    const words = fold(b);
    // The words of a brand can turn up anywhere in a record: the brand or the name must say it.
    const all = (await search(`"${b}"`, 151)).filter((h) => ` ${fold(`${h.brands} ${h.name}`)} `.includes(` ${words} `));
    // A name shared with a big foreign brand would flood in unrelated products: cap it.
    if (all.length <= 150) add(all, `brand ${b}`);
    else console.log(`skipped brand ${b} worldwide (${all.length}+ products; probably a different brand abroad)`);
    await sleep(1000);
  }
  console.log(`candidates: ${why.size}${addOnly ? ` new (the snapshot has ${kept.length})` : ""}`);

  const products: unknown[] = [];
  let nameless = 0;
  let gone = 0;
  let thin = 0;
  let elsewhere = 0;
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
    const mapped = mapOffProduct(gtin, { status: 1, product: p });
    if (!mapped || (addOnly && isJunkName(mapped.name, mapped.brand))) {
      nameless++;
      continue;
    }
    // Meal-prep companies that use a 615 barcode: cooked dishes sold to order, not shelf products.
    if (addOnly && MEAL_PREP.test(mapped.brand)) {
      nameless++;
      continue;
    }
    // Found by its brand name only, and the record says it is sold in other countries and not in
    // Nigeria: a different product under a shared name (Gino pasta in the UK).
    const soldIn = mapped.facts?.countries ?? [];
    if (addOnly && reason.startsWith("brand ") && soldIn.length > 0 && !soldIn.includes("nigeria")) {
      elsewhere++;
      continue;
    }
    // A routine refresh takes only what the clean-up rule would keep (an ingredient list, or a
    // staple with its nutrition panel): a name alone was removed on 2026-11-26.
    if (addOnly && removalReason({ status: "unverified", source: "off", isDemo: false, categoryId: mapped.categoryId, ingredientsText: mapped.ingredientsText, name: mapped.name, nutr: mapped.normalised.nutr })) {
      thin++;
      continue;
    }
    products.push(addOnly ? { gtin, reason, fetchedAt: today, product: p } : { gtin, reason, product: p });
    if (n % 50 === 0) console.log(`${n}/${why.size} fetched, ${products.length} kept`);
  }

  // A refresh keeps the snapshot's date: it is the date each seeded product says it was read on,
  // and new entries carry their own.
  const previous = addOnly ? (JSON.parse(readFileSync(OUT, "utf8")) as { fetchedAt: string }).fetchedAt : today;
  const snapshot = {
    fetchedAt: previous,
    source: "Open Food Facts (https://world.openfoodfacts.org), product pages linked per item",
    licence: "Open Database Licence (ODbL) 1.0; product data © Open Food Facts contributors",
    query: "countries en:nigeria, GS1 prefix 615, and brands sold in Nigeria (scripts/ops/fetch-off-nigeria.ts)",
    ...(addOnly ? { refreshedAt: today } : {}),
    products: [...kept, ...products],
  };
  writeFileSync(OUT, `${JSON.stringify(snapshot, null, 1)}\n`);
  console.log(
    `kept ${products.length} of ${why.size} (no name or not a food: ${nameless}, too little of the label: ${thin}, sold elsewhere only: ${elsewhere}, not retrievable: ${gone})${addOnly ? `; the snapshot now has ${kept.length + products.length}` : ""} → ${OUT}`,
  );
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
