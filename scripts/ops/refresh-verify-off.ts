/**
 * DEV CATALOGUE ONLY: refresh every product from Open Food Facts and mark the ones that pass
 * NutriLens's own data checks as "Auto-checked import".
 *
 *   tsx scripts/ops/refresh-verify-off.ts fetch <pgliteDir> <cache.json>   (read-only; calls OFF)
 *   tsx scripts/ops/refresh-verify-off.ts apply <pgliteDir> <cache.json> <report.json>
 *
 * It NEVER sets a product to "verified" (fix list 2026-11-28 P0-5): verified means staff checked
 * the physical pack and a second reviewer approved (four-eyes, A2). Products that pass the
 * automatic checks stay unverified, with a review note starting "Auto-checked in bulk", which the
 * app shows as "Auto-checked import". It refuses to run against Postgres (DATABASE_URL), with
 * NODE_ENV=production, or on any data directory outside a ".data" folder.
 *
 * Sources, best first: the live OFF record (with the curated snapshot overrides for name, brand,
 * category, kind and pack size applied on top), then the local OFF snapshot, then what we already
 * have. Fields OFF leaves empty never wipe values we already hold.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { completenessOf, normalize, parseIngredients } from "@nutrilens/rules";
import { connect, eq, schema } from "@nutrilens/db";
import { mapOffProduct, NAME_FIXES, OFF_FIELDS, type OffImport } from "../../apps/web/src/server/off-map";
import { popularImport, snapshotEntries } from "../../apps/web/src/server/popular-seed";

const TODAY = new Date().toISOString().slice(0, 10);
const OFF_NOTE = "From Open Food Facts; not yet checked by NutriLens.";
// Shown as "Auto-checked import", never "Checked against pack" (fix plan P0-07): the review note
// below starts "Bulk-verified", which is how the app tells this apart from a staff pack check.
const VERIFIED_NOTE = `Auto-checked in bulk from Open Food Facts data on ${TODAY}; not checked against the physical pack. Always read the pack.`;
// Starts "Auto-checked in bulk": BULK_VERIFIED in apps/web/src/lib/catalogue-quality.ts reads it as auto-checked.
const REVIEW_NOTE = `Auto-checked in bulk from Open Food Facts (${TODAY}) by scripts/ops/refresh-verify-off.ts on the dev catalogue. Not verified: no pack check, no second reviewer.`;
const UA = "NutriLens/0.1 (packaged-food lookup; Nigeria)";
const DELAY_MS = 700; // ~85 requests a minute: under OFF's 100/min limit for product reads.

type Cache = Record<string, { live: unknown | "absent" | "error"; fetchedAt: string }>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function openDb(dir: string) {
  if (process.env.DATABASE_URL) throw new Error("Refusing to run with DATABASE_URL set: this script is for a local PGlite dev catalogue only.");
  if (process.env.NODE_ENV === "production") throw new Error("Refusing to run with NODE_ENV=production: this script is for a local PGlite dev catalogue only.");
  // A local PGlite folder (apps/web/.data/dev, or a copy in a .data folder), never anything else.
  if (!/(?:^|[\\/])\.data[\\/]/.test(dir.replace(/[\\/]+$/, "") + "/")) throw new Error(`Refusing to run on ${dir}: give a PGlite folder inside a ".data" directory.`);
  return connect({ dataDir: dir });
}

async function fetchOne(gtin: string): Promise<unknown | "absent" | "error"> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${gtin}.json?fields=${OFF_FIELDS}`, {
        headers: { "User-Agent": UA, Accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 404) return "absent";
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      if (!res.ok) return "error";
      return await res.json();
    } catch {
      await sleep(2000 * attempt);
    }
  }
  return "error";
}

async function fetchAll(dir: string, cachePath: string) {
  const h = await openDb(dir);
  const rows = await h.db.select({ id: schema.products.id, barcode: schema.products.barcode, merged: schema.products.mergedIntoId }).from(schema.products);
  await h.close();
  let cache: Cache = {};
  try {
    cache = JSON.parse(readFileSync(cachePath, "utf8")) as Cache;
  } catch {
    /* new cache */
  }
  const todo = rows.filter((r) => !r.merged && r.barcode && !(r.barcode in cache && cache[r.barcode]!.live !== "error"));
  console.log(`${rows.length} products, ${todo.length} to fetch.`);
  let i = 0;
  for (const r of todo) {
    cache[r.barcode!] = { live: await fetchOne(r.barcode!), fetchedAt: new Date().toISOString() };
    if (++i % 25 === 0) {
      writeFileSync(cachePath, JSON.stringify(cache));
      console.log(`  ${i}/${todo.length}`);
    }
    await sleep(DELAY_MS);
  }
  writeFileSync(cachePath, JSON.stringify(cache));
  const v = Object.values(cache);
  console.log(`Done. ok ${v.filter((c) => typeof c.live === "object").length}, absent ${v.filter((c) => c.live === "absent").length}, error ${v.filter((c) => c.live === "error").length}.`);
}

type Version = typeof schema.productVersions.$inferSelect;
type Outcome = { id: string; barcode: string | null; source: string; action: "auto_checked" | "updated" | "unchanged" | "kept"; completeness: number; missing: string[]; problems: string[] };

function missingOf(name: string, brand: string, packSize: number | null, ingredients: string[], nutr: Record<string, number | null>, categoryId: string) {
  const out: string[] = [];
  if (!name.trim()) out.push("name");
  if (!brand.trim()) out.push("brand");
  if (!(packSize && packSize > 0)) out.push("pack size");
  if (!ingredients.length) out.push("ingredients");
  const gaps = Object.entries(nutr).filter(([, v]) => v === null).map(([k]) => k);
  if (gaps.length) out.push(`nutrition (${gaps.join(", ")})`);
  if (!categoryId || categoryId === "uncategorised") out.push("category");
  return out;
}

async function apply(dir: string, cachePath: string, reportPath: string) {
  const cache = JSON.parse(readFileSync(cachePath, "utf8")) as Cache;
  const snap = new Map(snapshotEntries().map((s) => [s.e.gtin, s]));
  const h = await openDb(dir);
  const db = h.db;
  const cats = new Map((await db.select().from(schema.categories)).map((c) => [c.id, c.name]));
  const [admin] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.role, "admin")).limit(1);
  const products = (await db.select().from(schema.products)).filter((p) => !p.mergedIntoId && p.currentVersionId);
  const report: Outcome[] = [];
  const changedIds: string[] = [];

  for (const p of products) {
    const [cur] = (await db.select().from(schema.productVersions).where(eq(schema.productVersions.id, p.currentVersionId!)).limit(1)) as [Version];
    if (p.status === "verified" && !/^(?:Bulk-verified|Auto-checked in bulk)/.test(cur.reviewNote ?? "")) {
      // Already verified by people: leave it alone.
      report.push({ id: p.id, barcode: p.barcode, source: "kept (staff-verified)", action: "kept", completeness: cur.completeness, missing: [], problems: cur.problems });
      continue;
    }

    // ---- Best available OFF record
    // Barcodes that start with 2 are in-store codes that any shop may reuse: an Open Food Facts
    // record with the same number is another product. (The demo "Zero Sugar Malt" was turned
    // into "Chicken caesar wrap", nutrition and all, this way.) Those keep what they have.
    const shared = /^2/.test(p.barcode ?? "");
    const c = p.barcode && !shared ? cache[p.barcode] : undefined;
    const s = p.barcode && !shared ? snap.get(p.barcode) : undefined;
    let off: OffImport | null = null;
    let source = "existing";
    // Allergen matching works on English text, so only English ingredients can be verified.
    const enText = (prod: unknown) => {
      const v = (prod as Record<string, unknown> | undefined)?.ingredients_text_en;
      return typeof v === "string" && v.trim().length > 0;
    };
    let english = p.source !== "off";
    if (c && typeof c.live === "object" && c.live) {
      const live = c.live as { status?: unknown; product?: Record<string, unknown> };
      off = s && live.product ? popularImport({ ...s.e, product: live.product as never }, s.fetchedAt) : mapOffProduct(p.barcode!, live);
      if (off) {
        source = "off-live";
        english = enText(live.product);
      }
    }
    if (!off && s) {
      off = popularImport(s.e, s.fetchedAt);
      if (off) {
        source = "off-snapshot";
        english = enText(s.e.product);
      }
    }

    // ---- Merge: OFF wins where it has a value; empty OFF fields never wipe ours.
    const keepNutrition = !off || Object.values(off.normalised.nutr).every((v) => v === null);
    const next = {
      name: off?.name || cur.name,
      brand: off?.brand || cur.brand,
      kind: off?.kind ?? cur.kind,
      categoryId: off && off.categoryId !== "uncategorised" && cats.has(off.categoryId) ? off.categoryId : cur.categoryId,
      packSize: off?.packSize ?? cur.packSize,
      ingredientsText: off?.ingredientsText || cur.ingredientsText,
      mayContain: off?.mayContain || cur.mayContain,
      labelBasis: keepNutrition ? cur.labelBasis : off!.basis,
      servingSize: keepNutrition ? cur.servingSize : off!.servingSize,
      label: keepNutrition ? cur.label : off!.label,
      energyKcal: keepNutrition ? cur.energyKcal : off!.normalised.nutr.energy_kcal,
      fatG: keepNutrition ? cur.fatG : off!.normalised.nutr.fat_g,
      saturatesG: keepNutrition ? cur.saturatesG : off!.normalised.nutr.saturates_g,
      sugarsG: keepNutrition ? cur.sugarsG : off!.normalised.nutr.sugars_g,
      saltG: keepNutrition ? cur.saltG : off!.normalised.nutr.salt_g,
      carbsG: keepNutrition ? cur.carbsG : off!.normalised.carbs_g,
      proteinG: keepNutrition ? cur.proteinG : off!.normalised.protein_g,
      fibreG: keepNutrition ? cur.fibreG : off!.normalised.fibre_g,
      problems: keepNutrition ? cur.problems : off!.normalised.problems,
      notes: (keepNutrition ? cur.notes : off!.normalised.notes).filter((n) => n !== VERIFIED_NOTE),
      sourceRef: off?.sourceRef ?? cur.sourceRef,
    };
    const nutr = { energy_kcal: next.energyKcal, fat_g: next.fatG, saturates_g: next.saturatesG, sugars_g: next.sugarsG, salt_g: next.saltG };
    const ingredients = next.ingredientsText ? parseIngredients(next.ingredientsText).items.map((i) => i.text) : [];
    const completeness = completenessOf({ name: next.name, brand: next.brand, packSize: next.packSize, ingredients, nutr, categoryId: next.categoryId });
    const missing = missingOf(next.name, next.brand, next.packSize, ingredients, nutr, next.categoryId);
    if (ingredients.length && !english) missing.push("English ingredients");

    // The app's own bar for "verified" (proposeVersion): 5 of 6 fields, a plausible panel. Plus English ingredients, always.
    // A product whose name NutriLens had to work out itself isn't verified from this data.
    const verify = completeness >= 5 && next.problems.length === 0 && ingredients.length > 0 && english && !NAME_FIXES.has(p.barcode ?? "");
    const notes = verify ? [...next.notes.filter((n) => n !== OFF_NOTE), VERIFIED_NOTE] : next.notes.includes(OFF_NOTE) || p.source !== "off" ? next.notes : [...next.notes, OFF_NOTE];

    const same =
      (["name", "brand", "kind", "categoryId", "packSize", "ingredientsText", "mayContain", "labelBasis", "servingSize", "energyKcal", "fatG", "saturatesG", "sugarsG", "saltG", "carbsG", "proteinG", "fibreG"] as const).every(
        (k) => (next[k] ?? null) === (cur[k] ?? null),
      ) && JSON.stringify(next.label) === JSON.stringify(cur.label);
    // "verify" now means "passed the automatic checks": the review note records it, never the status.
    const alreadyAuto = /^(?:Bulk-verified|Auto-checked in bulk)/.test(cur.reviewNote ?? "");
    if (same && verify === alreadyAuto && p.status !== "verified") {
      report.push({ id: p.id, barcode: p.barcode, source, action: "unchanged", completeness, missing, problems: next.problems });
      continue;
    }

    await db.transaction(async (tx) => {
      const all = await tx.select({ n: schema.productVersions.versionNo }).from(schema.productVersions).where(eq(schema.productVersions.productId, p.id));
      const [v] = await tx
        .insert(schema.productVersions)
        .values({
          productId: p.id,
          versionNo: Math.max(0, ...all.map((r) => r.n)) + 1,
          baseVersionId: cur.id,
          status: "live",
          categoryId: next.categoryId,
          kind: next.kind,
          name: next.name,
          brand: next.brand,
          packSize: next.packSize,
          ingredientsText: next.ingredientsText,
          mayContain: next.mayContain,
          labelBasis: next.labelBasis,
          servingSize: next.servingSize,
          label: next.label,
          energyKcal: next.energyKcal,
          fatG: next.fatG,
          saturatesG: next.saturatesG,
          sugarsG: next.sugarsG,
          saltG: next.saltG,
          carbsG: next.carbsG,
          fibreG: next.fibreG,
          proteinG: next.proteinG,
          notes,
          problems: next.problems,
          completeness,
          // Never a verifying version: only a pack check and a second reviewer verify (P0-5).
          verifies: false,
          needsSecondReview: false,
          source: "off",
          sourceRef: next.sourceRef,
          createdBy: null,
          reviewedAt: verify ? new Date() : null,
          reviewNote: verify ? REVIEW_NOTE : null,
        })
        .returning({ id: schema.productVersions.id });
      await tx.update(schema.productVersions).set({ status: "superseded" }).where(eq(schema.productVersions.id, cur.id));
      await tx
        .update(schema.products)
        .set({
          currentVersionId: v!.id,
          categoryId: next.categoryId,
          searchText: normalize(`${next.name} ${next.brand} ${cats.get(next.categoryId) ?? ""}`).slice(0, 500),
          // Never "verified" (fix list 2026-11-28 P0-5); an earlier bulk "verified" goes back to unverified.
          status: p.status === "verified" ? "unverified" : p.status,
          updatedAt: new Date(),
        })
        .where(eq(schema.products.id, p.id));
    });
    changedIds.push(p.id);
    report.push({ id: p.id, barcode: p.barcode, source, action: verify ? "auto_checked" : "updated", completeness, missing, problems: next.problems });
  }

  const count = (a: Outcome["action"]) => report.filter((r) => r.action === a).length;
  const summary = { autoChecked: count("auto_checked"), updated: count("updated"), unchanged: count("unchanged"), kept: count("kept") };
  await db.insert(schema.auditLog).values({
    action: "catalogue.bulk_off_refresh",
    actorId: admin?.id ?? null,
    target: "catalogue:dev",
    metadata: { ...summary, note: REVIEW_NOTE },
  });
  // H15: people who saved or ate a changed product are re-checked when the worker next runs.
  for (let i = 0; i < changedIds.length; i += 100) {
    const run = `bulk-off:${TODAY}:${i}`;
    await db
      .insert(schema.jobs)
      .values({ kind: "reassess.batch", payload: { productIds: changedIds.slice(i, i + 100), after: null, run }, dedupeKey: `reassess:${run}:start` })
      .onConflictDoNothing();
  }
  await h.close();
  writeFileSync(reportPath, JSON.stringify({ summary, products: report }, null, 1));
  console.log(summary);
}

const [mode, dir, cachePath, reportPath] = process.argv.slice(2);
const run = mode === "fetch" && dir && cachePath ? fetchAll(dir, cachePath) : mode === "apply" && dir && cachePath && reportPath ? apply(dir, cachePath, reportPath) : null;
if (!run) {
  console.error("Usage: refresh-verify-off.ts fetch <pgliteDir> <cache.json> | apply <pgliteDir> <cache.json> <report.json>");
  process.exit(2);
}
run.then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
