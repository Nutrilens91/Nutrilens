/**
 * Products nobody can get a rating for: "Not enough data" with no health profile at all (the
 * general result), because a value the score depends on (salt, sugar) isn't on record. For each
 * one, says what its own record offers as a way out, and archives the ones with none.
 *
 * Goes through the app's own catalogue code, so a product reads here as it does on the site.
 * Archiving is the catalogue removal of removed-products.ts: status "rejected", a row in
 * removed_products, nothing deleted. Undo on Admin, Removed products, or with restore-products.ts
 * and the export file.
 *
 *   DATABASE_URL=<db> npm run catalogue:not-enough-data -w @nutrilens/web               (dry run)
 *   DATABASE_URL=<db> npm run catalogue:not-enough-data -w @nutrilens/web -- --export   (also writes data/not-enough-data-<date>.json and .csv)
 *   DATABASE_URL=<db> npm run catalogue:not-enough-data -w @nutrilens/web -- --apply    (exports, then archives the "archive" group)
 *   ... -- --apply --all    (archives every product listed, fixable or not)
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assess, CONDITIONS, matchLabel, NO_NEEDS, type ConditionId, type HealthNeeds } from "@nutrilens/rules";
import { and, eq, inArray, isNull, schema, sql, withSystem } from "@nutrilens/db";
import { trustOf, type CatalogueProduct } from "../../apps/web/src/lib/catalogue-types";
import { categoryProducts, getProduct } from "../../apps/web/src/server/catalogue";
import { getDb } from "../../apps/web/src/server/db";
import { applyRemoval, ingredientCount, isStaple, type RemovalRow } from "../../apps/web/src/server/removed-products";
import { withCategoryChecks } from "../../apps/web/src/server/results";
import { getActiveRules } from "../../apps/web/src/server/rules-store";

/** What to do with the record, best first. */
type Action = "fill_from_record" | "source_has_value" | "likely_zero" | "archive";

const ACTION_LABEL: Record<Action, string> = {
  fill_from_record: "Keep: fill from its own record",
  source_has_value: "Keep: its source has the missing value (last re-verification report)",
  likely_zero: "Keep: the missing value is near zero for this kind of product; confirm and enter it",
  archive: "Archive: only the physical pack can complete it",
};

type Row = RemovalRow & {
  missing: string[];
  action: Action;
  why: string;
  conditionsBlocked: number;
  hasPicture: boolean;
  /** Archived, but one pack check from a rating: most of the panel and a real ingredient list. */
  bringBackFirst: boolean;
};

const num = (v: unknown): number => Number(v ?? 0);
const has = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** An ingredient that brings salt or sodium with it. */
const SALTY = /\b(salt|sodium|msg|monosodium|glutamate|bouillon|seasoning|stock|soy sauce|brine|baking (?:soda|powder)|bicarbonate|raising agent|e2[0-9]{2}|e3[0-9]{2}|e4[0-9]{2}|e5[0-9]{2}|e6[0-9]{2})\b/i;
/** An ingredient that brings sugar with it. */
const SUGARY = /\b(sugar|syrup|glucose|fructose|dextrose|sucrose|maltose|honey|molasses|juice|fruit|milk|lactose|malt|tomato|maltodextrin|caramel|date|raisin|chocolate|cocoa)\b/i;

/** An ingredient that brings fat with it. */
const FATTY = /\b(milk|cream|oil|fat|butter|coconut|cocoa|chocolate|nut|nuts|peanut|almond|soya|soy|egg|creamer|yoghurt|yogurt)\b/i;
/** Where milk sugar is there whatever the list says. */
const DAIRY = new Set(["milk", "milk-powder", "yoghurt", "yoghurt-drinks"]);

function decide(p: CatalogueProduct, missing: string[], used: number, sodiumMg: number | null, atSource: Map<string, string>): { action: Action; why: string; bringBackFirst: boolean } {
  const got = { bringBackFirst: false };
  const notes: string[] = [];
  let fromRecord = true;
  let likelyZero = true;
  for (const m of missing) {
    if (m === "salt_g") {
      if (has(sodiumMg)) notes.push(`sodium is on record (${sodiumMg} mg): salt = sodium × 2.5 = ${Math.round(sodiumMg * 2.5) / 1000} g`);
      else {
        fromRecord = false;
        if (p.ingredients.length && !p.ingredients.some((i) => SALTY.test(i))) notes.push("no salt or sodium ingredient in its list, so salt is at trace level");
        else likelyZero = false;
      }
    } else if (m === "sugars_g") {
      if (has(p.carbs_g) && p.carbs_g <= 0.5) notes.push(`carbohydrate is ${p.carbs_g} g, so sugar can't be more`);
      else {
        fromRecord = false;
        if (p.ingredients.length && !p.ingredients.some((i) => SUGARY.test(i)) && isStaple(p.categoryId, p.name) && !DAIRY.has(p.categoryId)) notes.push("a plain staple with no sugar ingredient in its list");
        else likelyZero = false;
      }
    } else if ((m === "fat_g" || m === "saturates_g") && p.kind === "drink" && p.ingredients.length && !p.ingredients.some((i) => FATTY.test(i))) {
      fromRecord = false;
      if (!notes.includes("a drink with no fat ingredient in its list, so fat and saturates are near zero")) notes.push("a drink with no fat ingredient in its list, so fat and saturates are near zero");
    } else {
      fromRecord = false;
      likelyZero = false;
    }
  }
  if (missing.length && fromRecord) return { action: "fill_from_record", why: notes.join("; "), ...got };
  const found = missing.map((m) => atSource.get(m));
  if (missing.length && found.every(Boolean)) return { action: "source_has_value", why: found.join(" "), ...got };
  if (missing.length && likelyZero) return { action: "likely_zero", why: notes.join("; "), ...got };
  const onRecord = ["energy_kcal", "fat_g", "saturates_g", "sugars_g", "salt_g"].filter((k) => has(p.nutr[k as keyof typeof p.nutr])).length;
  const gap = `missing ${missing.map((m) => m.replace(/_g$|_kcal$/, "")).join(", ") || "values"}; ${onRecord} of 5 panel values and ${p.ingredients.length ? `${p.ingredients.length} ingredients` : "no ingredient list"} on record`;
  const close = onRecord >= 3 && p.ingredients.length >= 3;
  return {
    action: "archive",
    why: `${gap}${used > 0 ? `; used ${used} time${used === 1 ? "" : "s"}` : ""}${close ? "; one pack check from a rating" : ""}`,
    bringBackFirst: close || used > 0,
  };
}

/** NutriLens's nutrient names in the re-verification report (reverify-products.ts). */
const REPORT_NAME: Record<string, string> = { Sugars: "sugars_g", Salt: "salt_g", Fat: "fat_g", "Saturated fat": "saturates_g", Calories: "energy_kcal" };

/** Per product id: the missing values its source holds, from the newest re-verification report. */
function sourceValues(): { file: string | null; byId: Map<string, Map<string, string>> } {
  const dir = join(__dirname, "..", "..", "apps", "web", ".data", "reverify");
  const byId = new Map<string, Map<string, string>>();
  const file = existsSync(dir) ? (readdirSync(dir).filter((f) => /^report-.*\.json$/.test(f)).sort().pop() ?? null) : null;
  if (!file) return { file, byId };
  const report = JSON.parse(readFileSync(join(dir, file), "utf8")) as { all: { id: string; findings: { code: string; source: string; text: string }[] }[] };
  for (const p of report.all)
    for (const f of p.findings) {
      const key = REPORT_NAME[f.text.split(":")[0] ?? ""];
      if (f.code !== "SOURCE_HAS_VALUE" || !key) continue;
      const m = byId.get(p.id) ?? new Map<string, string>();
      m.set(key, `${f.source}: ${f.text.replace("NutriLens has no value; source says", "").replace(/\s+/g, " ")}`);
      byId.set(p.id, m);
    }
  return { file, byId };
}

function csvCell(v: unknown): string {
  const s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function main(): Promise<number> {
  if (!process.env.DATABASE_URL && !process.env.DATABASE_DIR) {
    console.error("Set DATABASE_URL (or DATABASE_DIR for a PGlite database).");
    return 2;
  }
  const apply = process.argv.includes("--apply");
  const all = process.argv.includes("--all");
  const doExport = apply || process.argv.includes("--export");
  const db = await getDb();
  const rules = await getActiveRules();

  const live = await db
    .select({ p: schema.products, v: schema.productVersions })
    .from(schema.products)
    .innerJoin(schema.productVersions, eq(schema.productVersions.id, schema.products.currentVersionId))
    .where(and(inArray(schema.products.status, ["verified", "unverified"]), isNull(schema.products.mergedIntoId), eq(schema.products.isDemo, false)));

  const rowsOf = (r: unknown): Record<string, unknown>[] => (Array.isArray(r) ? r : ((r as { rows: Record<string, unknown>[] }).rows ?? []));
  const refs = await withSystem(db, async (tx) => {
    const count = async (table: "scans" | "saved_products" | "consumption_logs") =>
      new Map(rowsOf(await tx.execute(sql`select product_id, count(*) as n from ${sql.identifier(table)} group by product_id`)).map((r) => [String(r.product_id), num(r.n)]));
    return { scans: await count("scans"), saves: await count("saved_products"), logs: await count("consumption_logs") };
  });
  const demand = new Map(rowsOf(await db.execute(sql`select product_id, coalesce(sum(count), 0) as n from product_demand group by product_id`)).map((r) => [String(r.product_id), num(r.n)]));

  const source = sourceValues();
  const categories = new Map<string, CatalogueProduct[]>();
  const needsFor = (c: ConditionId): HealthNeeds => ({ conditions: [c], sensitivities: [], customAvoid: [] });
  const labels: Record<string, number> = {};
  const out: Row[] = [];
  let underReview = 0;

  for (const { p, v } of live) {
    const input = await getProduct(p.id);
    if (!input) continue;
    if (input.categoryId !== "uncategorised" && !categories.has(input.categoryId)) categories.set(input.categoryId, await categoryProducts(input.categoryId));
    const product = withCategoryChecks(input, categories.get(input.categoryId) ?? []);
    const a = assess(product, NO_NEEDS, rules);
    const label = matchLabel(a);
    labels[label] = (labels[label] ?? 0) + 1;
    if (a.status !== "insufficient") continue;
    // Values that can't be right are a different job (staff review), not a gap.
    if (a.underReview) {
      underReview++;
      continue;
    }
    const missing = (["sugars_g", "salt_g", "fat_g", "saturates_g", "energy_kcal"] as const).filter((k) => !has(product.nutr[k]));
    const sodium = has(product.extra?.sodium_mg) ? product.extra.sodium_mg : has(v.label?.sodium) ? Math.round((v.label.sodium as number) * 1000) : null;
    const scans = refs.scans.get(p.id) ?? 0;
    const saves = refs.saves.get(p.id) ?? 0;
    const logs = refs.logs.get(p.id) ?? 0;
    const dem = demand.get(p.id) ?? 0;
    // Only the values the general score turns on decide what can be filled.
    const blocking = missing.filter((m) => m === "salt_g" || m === "sugars_g");
    const { action, why, bringBackFirst } = decide(product, blocking.length ? blocking : [...missing], scans + saves + logs + dem, sodium, source.byId.get(p.id) ?? new Map());
    const conditionsBlocked = CONDITIONS.filter((c) => assess(product, needsFor(c), rules).status === "insufficient").length;
    out.push({
      id: p.id,
      barcode: p.barcode,
      name: v.name,
      brand: v.brand,
      category: input.categoryId,
      source: p.source,
      status: p.status,
      trust: trustOf(input),
      countries: p.countries ?? [],
      nafdac: p.nafdac,
      ingredientsText: v.ingredientsText ?? "",
      ingredientCount: ingredientCount(v.ingredientsText),
      mayContain: v.mayContain ?? "",
      labelBasis: v.labelBasis,
      servingSize: v.servingSize,
      packSize: v.packSize,
      nutrition: {
        energy_kcal: v.energyKcal, fat_g: v.fatG, saturates_g: v.saturatesG, sugars_g: v.sugarsG, salt_g: v.saltG,
        carbs_g: v.carbsG, protein_g: v.proteinG, fibre_g: v.fibreG, ...(v.extra ?? {}),
      },
      lastCheckedAt: p.lastCheckedAt ? new Date(p.lastCheckedAt).toISOString() : null,
      // RemovalRow's reason is the clean-up rule's; the real one is in `why` and removed_products.
      reason: ingredientCount(v.ingredientsText) === 0 ? "no_ingredients" : "too_few_ingredients",
      demand: dem,
      scans,
      saves,
      logs,
      missing,
      action,
      why,
      conditionsBlocked,
      hasPicture: !!p.imageUrl,
      bringBackFirst,
    });
  }

  const order: Action[] = ["fill_from_record", "source_has_value", "likely_zero", "archive"];
  out.sort((a, b) => order.indexOf(a.action) - order.indexOf(b.action) || Number(b.bringBackFirst) - Number(a.bringBackFirst) || a.category.localeCompare(b.category) || a.name.localeCompare(b.name));

  console.log(`Rules ${rules.version}. Live products: ${live.length}.`);
  console.log(`General result: ${Object.entries(labels).map(([k, n]) => `${k} ${n}`).join(", ")}.`);
  console.log(`Not enough data for everyone: ${out.length} (and ${underReview} "Data under review", left alone).\n`);
  for (const act of order) {
    const group = out.filter((r) => r.action === act);
    if (!group.length) continue;
    console.log(`== ${ACTION_LABEL[act]}: ${group.length}`);
    for (const r of group) console.log(`  ${r.bringBackFirst ? "* " : ""}${r.name} (${r.brand || "no brand"}) [${r.id}] ${r.category} · ${r.source}/${r.trust}${r.hasPicture ? " · picture" : ""}\n      ${r.why}`);
    console.log("");
  }
  console.log(`* = archived, but the first to bring back. Source values from ${source.file ?? "no re-verification report (run catalogue:reverify)"}.\n`);
  const liveIn: Record<string, number> = {};
  for (const { v } of live) liveIn[v.categoryId] = (liveIn[v.categoryId] ?? 0) + 1;
  const goneIn: Record<string, number> = {};
  for (const r of out) if (r.action === "archive") goneIn[r.category] = (goneIn[r.category] ?? 0) + 1;
  console.log("Category: live now → left after archiving");
  for (const [k, n] of Object.entries(goneIn).sort((a, b) => b[1] - a[1])) console.log(`  ${k.padEnd(20)} ${String(liveIn[k] ?? n).padStart(4)} → ${String((liveIn[k] ?? n) - n).padStart(3)}${(liveIn[k] ?? n) - n <= 0 ? "  EMPTY" : ""}`);

  if (!doExport) {
    console.log("\nDry run. --export writes the list; --apply archives the \"Archive\" group (--apply --all: every product listed).");
    return 0;
  }
  const date = new Date().toISOString().slice(0, 10);
  const outDir = process.env.EXPORT_DIR ?? join(__dirname, "..", "..", "data");
  const base = `not-enough-data-${date}`;
  mkdirSync(outDir, { recursive: true });
  const columns = ["action", "bringBackFirst", "why", "id", "barcode", "name", "brand", "category", "source", "status", "trust", "missing", "conditionsBlocked", "hasPicture", "ingredientCount", "nutrition", "ingredientsText", "packSize", "demand", "scans", "saves", "logs"] as const;
  writeFileSync(join(outDir, `${base}.json`), JSON.stringify({ createdAt: new Date().toISOString(), rules: rules.version, count: out.length, products: out }, null, 2));
  writeFileSync(join(outDir, `${base}.csv`), [columns.join(","), ...out.map((r) => columns.map((c) => csvCell(r[c])).join(","))].join("\r\n") + "\r\n");
  console.log(`\nWrote ${join(outDir, base)}.json and .csv.`);
  if (!apply) return 0;

  const ids = out.filter((r) => all || r.action === "archive").map((r) => r.id);
  const n = await applyRemoval(db, ids, `${base}.json`, { reason: "not_enough_data" });
  console.log(`Archived ${n} products (status "rejected", listed on Admin → Removed products). Restart the app: it caches products in memory.`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
