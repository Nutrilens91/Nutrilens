/**
 * Re-verifies every live product's nutrition and ingredients against its source as it is today,
 * and writes a report for staff. It changes no product: what to correct is a staff decision,
 * made on the product's admin page with the pack in hand.
 *
 *   npm run catalogue:reverify -w @nutrilens/web -- fetch <cache.json> [--foodinfo]
 *   npm run catalogue:reverify -w @nutrilens/web -- check <cache.json> <report.json>
 *   npm run catalogue:reverify -w @nutrilens/web -- queue <report.json>
 *
 * Database: DATABASE_URL (Postgres; safe while the app runs) or DATABASE_DIR (a PGlite folder;
 * stop `npm run dev` first, or point it at a copy).
 *
 * fetch: asks Open Food Facts for every live product's barcode (about 85 a minute, under OFF's
 *   limit; product barcode only, nothing about anyone). With --foodinfo it also reads Foodinfo's
 *   product list: two list requests, no lookups, counted in the monthly budget like the daily sync.
 *   Safe to stop and run again: barcodes already in the cache are skipped.
 * check: no network. Compares what NutriLens shows with each source and lists:
 *   - ALLERGENS_DIFFER     an allergen is in one ingredient list and not the other (high)
 *   - SERVING_AS_100       stored per-100 values match the source's per-serving values (high)
 *   - NUTRIENT_DIFFERS     a value differs beyond label rounding (high for sugar, salt, fat,
 *                          saturates and calories when off by more than a quarter; else medium)
 *   - MAY_CONTAIN_DIFFERS  the "may contain" allergens differ (medium)
 *   - INGREDIENTS_DIFFER   the ingredient lists differ in wording beyond small edits (medium)
 *   - IMPLAUSIBLE          values that can't be right whatever the source says (medium)
 *   - SOURCE_HAS_VALUE     NutriLens has no value where the source has one (low)
 *   - NOT_AT_SOURCE        the source no longer has the barcode (low)
 * queue: puts the products with a high or medium finding at the top of the verification queue
 *   (Admin > Verification queue), with the findings, in product_rechecks. A flag belongs to the
 *   version it was found on: a staff fix or verify clears it, and so does Dismiss. Products staff
 *   have edited or checked against the pack, and flags dismissed for the same version, are left
 *   alone. Flags no longer in the report are removed. Runs the database migrations first.
 * A difference does not mean NutriLens is the one that is wrong: sources change recipes and make
 * mistakes too. Each finding is a reason to check the physical pack.
 */
import { readFileSync, writeFileSync } from "node:fs";
import {
  DEFAULT_RULES,
  findTerms,
  matchText,
  normalize,
  parseIngredients,
  plausibilityIssues,
  type Product,
  type SensitivityId,
} from "@nutrilens/rules";
import { connect, eq, isNull, and, isNotNull, migrate, ne, schema } from "@nutrilens/db";
import { foodinfoSettings, listFoodinfoPage } from "../../apps/web/src/server/foodinfo";
import { mapFoodinfoProduct } from "../../apps/web/src/server/foodinfo-map";
import { mapOffProduct, OFF_FIELDS, type OffImport } from "../../apps/web/src/server/off-map";

const UA = "NutriLens/0.1 (packaged-food lookup; Nigeria)";
const DELAY_MS = 700;
const FOODINFO_PAGES = 5; // Stops early at the first short page: the free tier lists ~163.

type Cache = {
  off: Record<string, { live: unknown | "absent" | "error"; fetchedAt: string }>;
  foodinfo: Record<string, { item: unknown; fetchedAt: string }>;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Settings from apps/web/.env.local when they aren't in the environment already (tsx doesn't
 * load it; the file has "# comments" after values, which are dropped here).
 */
function loadEnvLocal() {
  // `npm run … -w @nutrilens/web` runs in apps/web; a direct `tsx` run may be at the repo root.
  let text = "";
  for (const path of [".env.local", "apps/web/.env.local"]) {
    try {
      text = readFileSync(path, "utf8");
      break;
    } catch {
      /* try the next */
    }
  }
  if (!text) return;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m || process.env[m[1]!] !== undefined) continue;
    let v = m[2]!.replace(/\s+#.*$/, "").trim();
    if (/^(["']).*\1$/.test(v)) v = v.slice(1, -1);
    process.env[m[1]!] = v;
  }
}

function open() {
  if (!process.env.DATABASE_DIR) loadEnvLocal();
  const url = process.env.DATABASE_URL;
  const dataDir = process.env.DATABASE_DIR;
  if (!url && !dataDir) throw new Error("Set DATABASE_URL (Postgres) or DATABASE_DIR (a PGlite folder).");
  return connect({ url, dataDir });
}

function readCache(path: string): Cache {
  try {
    const c = JSON.parse(readFileSync(path, "utf8")) as Partial<Cache>;
    return { off: c.off ?? {}, foodinfo: c.foodinfo ?? {} };
  } catch {
    return { off: {}, foodinfo: {} };
  }
}

async function liveProducts(db: Awaited<ReturnType<typeof open>>["db"]) {
  return db
    .select({ p: schema.products, v: schema.productVersions })
    .from(schema.products)
    .innerJoin(schema.productVersions, eq(schema.productVersions.id, schema.products.currentVersionId))
    .where(and(isNull(schema.products.mergedIntoId), isNotNull(schema.products.barcode), ne(schema.products.status, "rejected")));
}

// ---------------------------------------------------------------- fetch

async function fetchOff(gtin: string): Promise<unknown | "absent" | "error"> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${gtin}.json?fields=${OFF_FIELDS}`, {
        headers: { "User-Agent": UA, Accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 404) return "absent";
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      if (!res.ok) return "error";
      const body = (await res.json()) as { status?: unknown };
      return body.status === 0 ? "absent" : body;
    } catch {
      await sleep(2000 * attempt);
    }
  }
  return "error";
}

async function fetchAll(cachePath: string, withFoodinfo: boolean) {
  const h = await open();
  try {
    const rows = await liveProducts(h.db);
    const cache = readCache(cachePath);
    const save = () => writeFileSync(cachePath, JSON.stringify(cache));

    if (withFoodinfo) {
      const s = foodinfoSettings();
      if (!s.enabled) console.log(`Foodinfo skipped: ${s.reason}`);
      else {
        for (let page = 1; page <= FOODINFO_PAGES; page++) {
          const items = await listFoodinfoPage(h.db, page, s);
          if (typeof items === "string") {
            console.log(`Foodinfo page ${page}: ${items}. Stopped.`);
            break;
          }
          for (const item of items) {
            const imp = mapFoodinfoProduct(item);
            if (imp) cache.foodinfo[imp.gtin] = { item, fetchedAt: new Date().toISOString() };
          }
          console.log(`Foodinfo page ${page}: ${items.length} products.`);
          save();
          if (items.length < 100) break;
          await sleep(Math.ceil(60_000 / s.perMinute));
        }
      }
    }

    // Barcodes starting with 2 are in-store codes any shop may reuse: OFF's record is another product.
    const todo = rows.map((r) => r.p.barcode!).filter((b) => !/^2/.test(b) && !(b in cache.off && cache.off[b]!.live !== "error"));
    console.log(`${rows.length} live products; ${todo.length} to ask Open Food Facts about (about ${Math.ceil((todo.length * DELAY_MS) / 60_000)} min).`);
    let i = 0;
    for (const b of todo) {
      cache.off[b] = { live: await fetchOff(b), fetchedAt: new Date().toISOString() };
      if (++i % 25 === 0) {
        save();
        console.log(`  ${i}/${todo.length}`);
      }
      await sleep(DELAY_MS);
    }
    save();
    const v = Object.values(cache.off);
    console.log(
      `Done. Open Food Facts: found ${v.filter((c) => typeof c.live === "object").length}, not there ${v.filter((c) => c.live === "absent").length}, failed ${v.filter((c) => c.live === "error").length}. Foodinfo: ${Object.keys(cache.foodinfo).length}.`,
    );
  } finally {
    await h.close();
  }
}

// ---------------------------------------------------------------- check

type Severity = "high" | "medium" | "low";
type Code = "ALLERGENS_DIFFER" | "SERVING_AS_100" | "NUTRIENT_DIFFERS" | "MAY_CONTAIN_DIFFERS" | "INGREDIENTS_DIFFER" | "IMPLAUSIBLE" | "SOURCE_HAS_VALUE" | "NOT_AT_SOURCE";
interface Finding {
  code: Code;
  severity: Severity;
  source: "Open Food Facts" | "Foodinfo" | "NutriLens";
  text: string;
}
interface ProductReport {
  id: string;
  /** The product version the findings are about. */
  versionId: string;
  barcode: string;
  name: string;
  brand: string;
  status: string;
  storedSource: string;
  sources: string[];
  findings: Finding[];
}

const NUTRIENTS = [
  ["energy_kcal", "Calories", "kcal", 10],
  ["fat_g", "Fat", "g", 0.5],
  ["saturates_g", "Saturated fat", "g", 0.5],
  ["sugars_g", "Sugars", "g", 0.5],
  ["salt_g", "Salt", "g", 0.15],
  ["carbs_g", "Carbohydrate", "g", 0.5],
  ["protein_g", "Protein", "g", 0.5],
  ["fibre_g", "Fibre", "g", 0.5],
] as const;
type NutrientKey = (typeof NUTRIENTS)[number][0];
const HEADLINE = new Set<NutrientKey>(["energy_kcal", "fat_g", "saturates_g", "sugars_g", "salt_g"]);
/** Label rounding and recipe drift we accept: 10 %, or the nutrient's floor above. */
const REL_TOLERANCE = 0.1;

type Values = Record<NutrientKey, number | null>;
type Version = typeof schema.productVersions.$inferSelect;

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const fmt = (v: number) => String(Math.round(v * 100) / 100);

function storedValues(v: Version): Values {
  return {
    energy_kcal: v.energyKcal,
    fat_g: v.fatG,
    saturates_g: v.saturatesG,
    sugars_g: v.sugarsG,
    salt_g: v.saltG,
    carbs_g: v.carbsG,
    protein_g: v.proteinG,
    fibre_g: v.fibreG,
  };
}

function sourceValues(imp: OffImport): Values {
  const n = imp.normalised;
  return { ...n.nutr, carbs_g: n.carbs_g, protein_g: n.protein_g, fibre_g: n.fibre_g } as Values;
}

function differs(a: number, b: number, floor: number): boolean {
  return Math.abs(a - b) > Math.max(floor, REL_TOLERANCE * Math.max(Math.abs(a), Math.abs(b)));
}

/**
 * Food allergens checked here. Not water (aquagenic urticaria: nearly every list has water),
 * and not the intolerances (lactose, fructose, MSG, caffeine): they follow from the allergens
 * or the ingredients, and differ between sources on wording alone.
 */
const CHECKED: readonly SensitivityId[] = [
  "fish", "crustaceans", "molluscs", "peanut", "tree_nuts", "milk", "egg", "gluten", "soy", "sesame",
  "mustard", "celery", "lupin", "sulphites", "maize", "phenylalanine",
];

/** Allergens the rules engine would find in a text, by lexicon id. */
function allergensIn(text: string, asList: boolean): Set<SensitivityId> {
  const out = new Set<SensitivityId>();
  if (!text.trim()) return out;
  const match = asList ? matchText(parseIngredients(text).items.map((i) => i.text)) : text;
  for (const id of CHECKED) {
    const lex = DEFAULT_RULES.lexicons[id];
    if (lex && findTerms(match, lex.terms, lex.exclusions).length) out.add(id);
  }
  return out;
}

function words(text: string): Set<string> {
  return new Set(
    normalize(text)
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3),
  );
}

function similarity(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  if (!x.size && !y.size) return 1;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both);
}

const nameOf = (id: SensitivityId) => DEFAULT_RULES.lexicons[id]?.label ?? id;
const list = (ids: Iterable<SensitivityId>) => [...ids].map(nameOf).join(", ");

function compare(v: Version, unit: string, imp: OffImport, source: Finding["source"]): Finding[] {
  const out: Finding[] = [];
  const stored = storedValues(v);
  const src = sourceValues(imp);

  // Per-serving values stored as per 100 (corn flakes at 185 kcal). Needs a serving that isn't 100.
  const serving = imp.servingSize ?? v.servingSize;
  let swapped = false;
  if (num(serving) && serving > 0 && Math.abs(serving - 100) > 5) {
    const hits = NUTRIENTS.filter(([k]) => {
      const a = stored[k];
      const b = src[k];
      return num(a) && num(b) && b > 1 && !differs(a, (b * serving) / 100, 0.1) && differs(a, b, 0.1);
    });
    if (hits.length >= 2) {
      swapped = true;
      out.push({
        code: "SERVING_AS_100",
        severity: "high",
        source,
        text: `Values look like one ${fmt(serving)} ${unit} serving stored as per 100 ${unit}: ${hits
          .map(([k, label, u]) => `${label.toLowerCase()} ${fmt(stored[k]!)} ${u} (source: ${fmt(src[k]!)} ${u} per 100, ${fmt((src[k]! * serving) / 100)} ${u} per serving)`)
          .join("; ")}.`,
      });
    }
  }

  if (!swapped) {
    for (const [k, label, u, floor] of NUTRIENTS) {
      const a = stored[k];
      const b = src[k];
      if (num(a) && num(b) && differs(a, b, floor)) {
        const off = Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b));
        // A 0 at the source is often a blank field there, not a measured zero.
        const blank = b === 0;
        out.push({
          code: "NUTRIENT_DIFFERS",
          severity: HEADLINE.has(k) && off > 0.25 && !blank ? "high" : "medium",
          source,
          text: `${label}: NutriLens ${fmt(a)} ${u}, source ${fmt(b)} ${u} per 100 ${unit}.${blank ? " (The source's 0 may be a blank.)" : ""}`,
        });
      } else if (a === null && num(b)) {
        out.push({ code: "SOURCE_HAS_VALUE", severity: "low", source, text: `${label}: NutriLens has no value; source says ${fmt(b)} ${u} per 100 ${unit}.` });
      }
    }
  }

  // Ingredients: compared by the allergens the rules engine finds, then by wording.
  if (v.ingredientsText.trim() && imp.ingredientsText.trim()) {
    const ours = allergensIn(v.ingredientsText, true);
    const theirs = allergensIn(imp.ingredientsText, true);
    const added = [...theirs].filter((id) => !ours.has(id));
    const gone = [...ours].filter((id) => !theirs.has(id));
    if (added.length || gone.length)
      out.push({
        code: "ALLERGENS_DIFFER",
        severity: "high",
        source,
        text: [added.length ? `source's list has ${list(added)}, NutriLens's doesn't` : "", gone.length ? `NutriLens's list has ${list(gone)}, source's doesn't` : ""]
          .filter(Boolean)
          .join("; ")
          .replace(/^./, (c) => c.toUpperCase()) + ".",
      });
    const sim = similarity(v.ingredientsText, imp.ingredientsText);
    if (sim < 0.75)
      out.push({
        code: "INGREDIENTS_DIFFER",
        severity: "medium",
        source,
        text: `Ingredient lists differ (${Math.round(sim * 100)}% of words shared). NutriLens: "${v.ingredientsText.slice(0, 160)}${v.ingredientsText.length > 160 ? "…" : ""}" Source: "${imp.ingredientsText.slice(0, 160)}${imp.ingredientsText.length > 160 ? "…" : ""}"`,
      });
  } else if (!v.ingredientsText.trim() && imp.ingredientsText.trim()) {
    out.push({ code: "SOURCE_HAS_VALUE", severity: "low", source, text: "NutriLens has no ingredient list; the source has one." });
  }

  const ourTrace = allergensIn(v.mayContain, false);
  const theirTrace = allergensIn(imp.mayContain, false);
  const tAdded = [...theirTrace].filter((id) => !ourTrace.has(id));
  if (tAdded.length) out.push({ code: "MAY_CONTAIN_DIFFERS", severity: "medium", source, text: `Source says it may contain ${list(tAdded)}; NutriLens doesn't.` });
  return out;
}

function plausibility(v: Version, categoryName: string): Finding[] {
  const s = storedValues(v);
  const product = {
    name: v.name,
    brand: v.brand,
    kind: v.kind,
    categoryId: v.categoryId,
    categoryName,
    ingredients: v.ingredientsText ? parseIngredients(v.ingredientsText).items.map((i) => i.text) : [],
    nutr: { energy_kcal: s.energy_kcal, fat_g: s.fat_g, saturates_g: s.saturates_g, sugars_g: s.sugars_g, salt_g: s.salt_g },
    carbs_g: s.carbs_g,
    protein_g: s.protein_g,
    fibre_g: s.fibre_g,
    servingSize: v.servingSize,
  } as unknown as Product;
  return plausibilityIssues(product).map((text) => ({ code: "IMPLAUSIBLE" as const, severity: "medium" as const, source: "NutriLens" as const, text }));
}

const RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

async function check(cachePath: string, reportPath: string) {
  const cache = readCache(cachePath);
  const h = await open();
  let rows: Awaited<ReturnType<typeof liveProducts>>;
  let cats: Map<string, string>;
  try {
    rows = await liveProducts(h.db);
    cats = new Map((await h.db.select().from(schema.categories)).map((c) => [c.id, c.name]));
  } finally {
    await h.close();
  }

  const products: ProductReport[] = [];
  for (const { p, v } of rows) {
    const unit = v.kind === "drink" ? "ml" : "g";
    const findings: Finding[] = [];
    const sources: string[] = [];
    const off = cache.off[p.barcode!];
    if (off && typeof off.live === "object" && off.live) {
      const imp = mapOffProduct(p.barcode!, off.live);
      if (imp) {
        sources.push("Open Food Facts");
        findings.push(...compare(v, unit, imp, "Open Food Facts"));
      }
    } else if (off?.live === "absent" && v.source === "off") {
      findings.push({ code: "NOT_AT_SOURCE", severity: "low", source: "Open Food Facts", text: "Open Food Facts no longer has this barcode." });
    }
    const fi = cache.foodinfo[p.barcode!];
    if (fi) {
      const imp = mapFoodinfoProduct(fi.item);
      if (imp) {
        sources.push("Foodinfo");
        findings.push(...compare(v, unit, imp, "Foodinfo"));
      }
    } else if (v.source === "foodinfo" && Object.keys(cache.foodinfo).length) {
      findings.push({ code: "NOT_AT_SOURCE", severity: "low", source: "Foodinfo", text: "Foodinfo's list no longer has this barcode." });
    }
    findings.push(...plausibility(v, cats.get(v.categoryId) ?? ""));
    findings.sort((a, b) => RANK[a.severity] - RANK[b.severity]);
    products.push({ id: p.id, versionId: v.id, barcode: p.barcode!, name: v.name, brand: v.brand, status: p.status, storedSource: v.source, sources, findings });
  }

  const flagged = products.filter((r) => r.findings.some((f) => f.severity !== "low"));
  flagged.sort((a, b) => RANK[a.findings[0]!.severity] - RANK[b.findings[0]!.severity] || b.findings.length - a.findings.length);
  const byCode: Record<string, number> = {};
  for (const r of products) for (const f of r.findings) byCode[f.code] = (byCode[f.code] ?? 0) + 1;
  const summary = {
    checkedAt: new Date().toISOString(),
    products: products.length,
    comparedWithASource: products.filter((r) => r.sources.length).length,
    noSource: products.filter((r) => !r.sources.length).length,
    clean: products.filter((r) => !r.findings.some((f) => f.severity !== "low")).length,
    withHigh: products.filter((r) => r.findings.some((f) => f.severity === "high")).length,
    withMediumOnly: products.filter((r) => r.findings.some((f) => f.severity === "medium") && !r.findings.some((f) => f.severity === "high")).length,
    findings: byCode,
  };
  writeFileSync(reportPath, JSON.stringify({ summary, flagged, all: products }, null, 1));
  writeFileSync(reportPath.replace(/\.json$/i, "") + ".md", markdown(summary, flagged));
  console.log(summary);
  console.log(`Report: ${reportPath} (and .md for staff).`);
}

function markdown(summary: Record<string, unknown> & { findings: Record<string, number> }, flagged: ProductReport[]): string {
  const lines = [
    `# Product re-verification, ${String(summary.checkedAt).slice(0, 10)}`,
    "",
    `${summary.products} live products; ${summary.comparedWithASource} compared with a source, ${summary.noSource} with no source to compare. ` +
      `${summary.clean} have no medium or high findings; ${summary.withHigh} have a high one.`,
    "",
    "A difference is a reason to check the physical pack, not proof that NutriLens is wrong. Correct a product on its admin page (Admin › Products).",
    "",
    "| Finding | Count |",
    "| --- | --- |",
    ...Object.entries(summary.findings).map(([c, n]) => `| ${c} | ${n} |`),
    "",
  ];
  for (const r of flagged) {
    lines.push(`## ${r.name}${r.brand ? ` (${r.brand})` : ""}`, "", `\`${r.id}\` · barcode ${r.barcode} · ${r.status} · from ${r.storedSource}`, "");
    for (const f of r.findings) lines.push(`- **${f.severity}** ${f.code} [${f.source}]: ${f.text.replace(/\|/g, "\\|")}`);
    lines.push("");
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------- queue

async function queue(reportPath: string) {
  const report = JSON.parse(readFileSync(reportPath, "utf8")) as { summary: { checkedAt: string }; all: ProductReport[] };
  const reportDate = report.summary.checkedAt.slice(0, 10);
  const h = await open();
  try {
    const applied = await migrate(h.db);
    if (applied.length) console.log(`Migrations applied: ${applied.join(", ")}.`);
    const live = new Map((await liveProducts(h.db)).map((r) => [r.p.id, r]));
    const existing = new Map((await h.db.select().from(schema.productRechecks)).map((r) => [r.productId, r]));
    const out = { flagged: 0, updated: 0, keptDismissed: 0, skippedStaff: 0, skippedStale: 0, removed: 0 };
    const keep = new Set<string>();
    for (const r of report.all) {
      const findings = r.findings.filter((f) => f.severity !== "low");
      if (!findings.length) continue;
      const row = live.get(r.id);
      // The product changed since the check, or isn't live any more: run the check again.
      if (!row || row.v.id !== r.versionId) {
        out.skippedStale++;
        continue;
      }
      // Staff edited it or checked it against the pack: their record wins over a source.
      if (row.p.status === "verified" || row.v.createdBy) {
        out.skippedStaff++;
        continue;
      }
      keep.add(r.id);
      const before = existing.get(r.id);
      if (before?.dismissedAt && before.versionId === r.versionId) {
        out.keptDismissed++;
        continue;
      }
      const severity = findings.some((f) => f.severity === "high") ? "high" : "medium";
      const values = { versionId: r.versionId, severity, findings, reportDate, flaggedAt: new Date(), dismissedAt: null, dismissedBy: null, dismissNote: null } as const;
      await h.db
        .insert(schema.productRechecks)
        .values({ productId: r.id, ...values, findings })
        .onConflictDoUpdate({ target: schema.productRechecks.productId, set: { ...values, findings } });
      if (before) out.updated++;
      else out.flagged++;
    }
    // Open flags the latest report no longer has: resolved at the source or here.
    for (const [id, r] of existing) {
      if (keep.has(id) || r.dismissedAt) continue;
      await h.db.delete(schema.productRechecks).where(eq(schema.productRechecks.productId, id));
      out.removed++;
    }
    await h.db.insert(schema.auditLog).values({ action: "catalogue.recheck_queue", actorId: null, target: `report:${reportDate}`, metadata: out });
    console.log(out);
  } finally {
    await h.close();
  }
}

const args = process.argv.slice(2);
const [mode, a, b] = args;
const run =
  mode === "fetch" && a
    ? fetchAll(a, args.includes("--foodinfo"))
    : mode === "check" && a && b
      ? check(a, b)
      : mode === "queue" && a
        ? queue(a)
        : null;
if (!run) {
  console.error("Usage: reverify-products.ts fetch <cache.json> [--foodinfo] | check <cache.json> <report.json> | queue <report.json>");
  process.exit(2);
}
run.then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
