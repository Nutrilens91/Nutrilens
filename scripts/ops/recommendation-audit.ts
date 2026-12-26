/**
 * Recommendation audit of the whole live catalogue: for every product that isn't a Good match
 * for a profile, does it get a better option, and if not, why not? Read-only. Run after a rules
 * change, a change to the recommender (packages/rules/src/alternatives.ts) or a big import.
 *
 *   DATABASE_URL=<db> npm run catalogue:recommendation-audit -w @nutrilens/web
 *   DATABASE_DIR="$PWD/apps/web/.data/dev" npm run catalogue:recommendation-audit -w @nutrilens/web   # stop `npm run dev` first
 *
 * Add --json for a machine-readable report.
 *
 * --ranker ml audits the learned ordering (docs/recommender.md): candidates are the category
 * plus the learned neighbours above RECOMMENDER_MIN_SIMILARITY, the recommender service
 * (RECOMMENDER_URL, RECOMMENDER_SECRET) orders what the rules engine allowed, and the same
 * invariants are checked on the result, plus two: every option is one the rules engine made
 * eligible, and an option from another category is a neighbour above the floor. The service
 * must answer every time: a request it fails, or an answer that isn't the set it was sent, ends
 * the audit as failed, because a fallback to the rule order would hide what the model does.
 * Popularity features are left empty here (they need the app's counters), so the order can
 * differ slightly from production; the invariants don't depend on the order.
 *
 * How to read it: "no_category" and "no_usable_data" are catalogue gaps (file the product,
 * add its ingredients and panel); "none_good_enough" means the whole category scores below a
 * Moderate match for that profile; "none_better" means the product is already near the best
 * we have. Options with no reason, or a tier larger than the limit, are bugs.
 */
import { connect, eq, gte, inArray, schema } from "@nutrilens/db";
import {
  assess,
  completenessOf,
  DEFAULT_RULES,
  eligible,
  generalScore,
  present,
  rankByScore,
  foreignIngredientLanguage,
  joinPrecautions,
  parseIngredients,
  recommend,
  wantsBetterOption,
  type HealthNeeds,
  type NoOptionsReason,
  type Eligible,
  type Product,
} from "@nutrilens/rules";
import { REC_PROFILES } from "../../apps/web/src/lib/rec-profiles";
import { featuresFor, NO_LOOKUPS, type RankedProduct } from "../../apps/web/src/server/rec-features";

/** As MAX_RANKED in apps/web/src/server/recommender.ts. */
const MAX_RANKED = 100;

/** Asks the service to order the eligible candidates. Throws unless it answers with exactly the set it was sent. */
async function modelOrder(scanned: RankedProduct, list: Eligible[], n: HealthNeeds, features: (e: Eligible) => Record<string, number | null>): Promise<{ ordered: Eligible[]; model: string }> {
  const sent = list.slice(0, MAX_RANKED);
  const res = await fetch(`${process.env.RECOMMENDER_URL!.replace(/\/+$/, "")}/rank`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${process.env.RECOMMENDER_SECRET}` },
    body: JSON.stringify({
      scanned: { id: scanned.id, kind: scanned.kind },
      profile: { conditions: n.conditions },
      history: [],
      candidates: sent.map((e) => ({ id: e.product.id, features: features(e) })),
    }),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`the recommender service answered ${res.status} for ${scanned.id}`);
  const reply = (await res.json()) as { model?: unknown; ranked?: { id?: unknown }[] };
  const byId = new Map(sent.map((e) => [e.product.id, e]));
  const ordered: Eligible[] = [];
  for (const r of Array.isArray(reply.ranked) ? reply.ranked : []) {
    const e = typeof r.id === "string" ? byId.get(r.id) : undefined;
    if (!e) throw new Error(`the recommender service named a product it wasn't sent, or one twice, for ${scanned.id}`);
    byId.delete(e.product.id);
    ordered.push(e);
  }
  if (byId.size || typeof reply.model !== "string") throw new Error(`the recommender service left out candidates for ${scanned.id}`);
  return { ordered: [...ordered, ...list.slice(MAX_RANKED)], model: reply.model };
}

/** The audit profiles, shared with the judgments page (apps/web/src/lib/rec-profiles.ts). */
const PROFILES: [string, HealthNeeds][] = REC_PROFILES.map((p) => [p.label, p.needs]);

const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : "-");

async function main(): Promise<number> {
  const url = process.env.DATABASE_URL;
  const dataDir = process.env.DATABASE_DIR;
  if (!url && !dataDir) {
    console.error("Set DATABASE_URL (or DATABASE_DIR for a PGlite copy).");
    return 2;
  }
  const rankerArg = process.argv.indexOf("--ranker");
  const ranker = rankerArg >= 0 ? process.argv[rankerArg + 1] : "rules";
  if (ranker !== "rules" && ranker !== "ml") {
    console.error("--ranker takes rules or ml.");
    return 2;
  }
  const ml = ranker === "ml";
  if (ml && (!process.env.RECOMMENDER_URL || !process.env.RECOMMENDER_SECRET)) {
    console.error("--ranker ml needs RECOMMENDER_URL and RECOMMENDER_SECRET (the service must be running).");
    return 2;
  }
  const floorRaw = process.env.RECOMMENDER_MIN_SIMILARITY;
  const floor = ml && floorRaw && Number.isFinite(Number(floorRaw)) && Number(floorRaw) > 0 && Number(floorRaw) <= 1 ? Number(floorRaw) : null;
  const h = await connect({ url, dataDir });
  try {
    const rows = await h.db
      .select({ p: schema.products, v: schema.productVersions })
      .from(schema.products)
      .innerJoin(schema.productVersions, eq(schema.productVersions.id, schema.products.currentVersionId))
      .where(inArray(schema.products.status, ["verified", "unverified"]));

    const products: RankedProduct[] = rows
      .filter(({ p }) => !p.mergedIntoId)
      .map(({ p, v }) => {
        const parsed = v.ingredientsText ? parseIngredients(v.ingredientsText) : null;
        const ingredients = parsed ? parsed.items.map((i) => i.text) : [];
        const nutr = { energy_kcal: v.energyKcal, fat_g: v.fatG, saturates_g: v.saturatesG, sugars_g: v.sugarsG, salt_g: v.saltG };
        return {
          id: p.id, name: v.name, brand: v.brand, categoryId: v.categoryId, categoryName: v.categoryId, kind: v.kind,
          packSize: v.packSize ?? 0, verified: p.status === "verified",
          completeness: completenessOf({ name: v.name, brand: v.brand, packSize: v.packSize, ingredients, nutr, categoryId: v.categoryId }),
          ingredients, allergyAdvice: parsed?.advice ?? "", mayContain: joinPrecautions(v.mayContain, parsed?.mayContain), nutr,
          carbs_g: v.carbsG, protein_g: v.proteinG, fibre_g: v.fibreG,
          nafdac: p.nafdac, processingGrade: p.processingGrade,
        };
      })
      // A fixed order, so two runs on the same catalogue give the same report byte for byte.
      .sort((a, b) => a.id.localeCompare(b.id));
    const byId = new Map(products.map((p) => [p.id, p]));

    // Learned neighbours above the floor, by scanned product (learned ordering only).
    const neighbours = new Map<string, Map<string, number>>();
    if (floor !== null) {
      const near = await h.db.select().from(schema.productNeighbours).where(gte(schema.productNeighbours.similarity, floor));
      for (const n of near) {
        if (!byId.has(n.neighbourId)) continue;
        if (!neighbours.has(n.productId)) neighbours.set(n.productId, new Map());
        neighbours.get(n.productId)!.set(n.neighbourId, n.similarity);
      }
    }
    const models = new Set<string>();
    let crossCategory = 0;

    const byCategory = new Map<string, Product[]>();
    for (const p of products) byCategory.set(p.categoryId, [...(byCategory.get(p.categoryId) ?? []), p]);

    const byProfile: Record<string, { wantBetter: number; withVerified: number; withAny: number; empty: Partial<Record<NoOptionsReason, number>> }> = {};
    const problems: string[] = [];
    let options = 0;
    for (const [name, n] of PROFILES) {
      const row: (typeof byProfile)[string] = (byProfile[name] = { wantBetter: 0, withVerified: 0, withAny: 0, empty: {} });
      for (const p of products) {
        if (!wantsBetterOption(assess(p, n, DEFAULT_RULES))) continue;
        row.wantBetter++;
        const category = byCategory.get(p.categoryId) ?? [];
        const near = neighbours.get(p.id) ?? new Map<string, number>();
        let rec: ReturnType<typeof recommend>;
        let allowed: Set<string> | null = null;
        if (!ml) rec = recommend(p, category, n, DEFAULT_RULES);
        else {
          const inCategory = new Set(category.map((c) => c.id));
          const added = [...near.keys()].filter((id) => !inCategory.has(id)).map((id) => byId.get(id)!);
          const gate = eligible(p, added.length ? [...category, ...added] : category, n, DEFAULT_RULES, { pool: added.length ? "wide" : "category" });
          allowed = new Set(gate.eligible.map((e) => e.product.id));
          let ordered = rankByScore(gate.eligible);
          if (ordered.length > 1) {
            const general = generalScore(p, DEFAULT_RULES);
            const lookups = { ...NO_LOOKUPS, similarity: near };
            const answer = await modelOrder(p, ordered, n, (e) => featuresFor(p, gate.base, general, e, n.conditions, lookups));
            ordered = answer.ordered;
            models.add(answer.model);
          }
          rec = present(p, gate, ordered, n, DEFAULT_RULES, {});
        }
        const all = [...rec.verified, ...rec.unverified];
        if (rec.verified.length) row.withVerified++;
        if (all.length) row.withAny++;
        else if (rec.empty) row.empty[rec.empty] = (row.empty[rec.empty] ?? 0) + 1;
        options += all.length;
        // Invariants: these must never happen, whatever the catalogue holds.
        if (all.length > 3) problems.push(`${p.id} [${name}]: ${all.length} options (limit 3)`);
        if (!all.length && !rec.empty) problems.push(`${p.id} [${name}]: no options and no reason`);
        for (const alt of all) {
          if (!alt.reasons.length) problems.push(`${p.id} [${name}]: ${alt.product.id} offered with no reason`);
          if (alt.assessment.status !== "scored") problems.push(`${p.id} [${name}]: ${alt.product.id} offered with status ${alt.assessment.status}`);
          if (allowed && !allowed.has(alt.product.id)) problems.push(`${p.id} [${name}]: ${alt.product.id} offered but the rules engine didn't make it eligible`);
          const sameCategory = alt.product.categoryId === p.categoryId && alt.product.kind === p.kind;
          if (!sameCategory) {
            // Learned ordering only: a neighbour of the same kind, at or above the floor.
            const similarity = near.get(alt.product.id);
            if (ml && floor !== null && similarity !== undefined && similarity >= floor && alt.product.kind === p.kind) crossCategory++;
            else problems.push(`${p.id} [${name}]: ${alt.product.id} is another category or kind${ml ? " and not a neighbour above the similarity floor" : ""}`);
          }
        }
      }
    }

    // What each category can offer at all: products with data good enough to be an option.
    const categories = [...byCategory]
      .filter(([c]) => c !== "uncategorised")
      .map(([id, ps]) => {
        const usable = ps.filter((q) => q.completeness >= DEFAULT_RULES.alternativeMinCompleteness && q.ingredients.length > 0 && !foreignIngredientLanguage(q.ingredients));
        return { id, products: ps.length, verified: ps.filter((q) => q.verified).length, usable: usable.length, usableVerified: usable.filter((q) => q.verified).length };
      })
      .sort((a, b) => b.products - a.products || a.id.localeCompare(b.id));
    for (const r of Object.values(byProfile)) r.empty = Object.fromEntries(Object.entries(r.empty).sort(([a], [b]) => a.localeCompare(b)));
    const gaps = {
      products: products.length,
      verified: products.filter((p) => p.verified).length,
      uncategorised: byCategory.get("uncategorised")?.length ?? 0,
      categoriesWithNoUsableProduct: categories.filter((c) => !c.usable).map((c) => c.id),
    };
    const report = {
      rulesVersion: DEFAULT_RULES.version,
      ...(ml ? { ranker: { mode: "ml", models: [...models].sort(), similarityFloor: floor, crossCategoryOptions: crossCategory } } : {}),
      gaps,
      byProfile,
      categories,
      options,
      problems,
    };

    if (process.argv.includes("--json")) console.log(JSON.stringify(report, null, 2));
    else {
      if (ml) console.log(`Learned ordering: model ${[...models].sort().join(", ") || "(never asked: no product had two eligible candidates)"}, similarity floor ${floor ?? "not set (category only)"}, ${crossCategory} options from another category`);
      console.log(`Rules ${report.rulesVersion}: ${gaps.products} live products (${gaps.verified} verified), ${gaps.uncategorised} uncategorised`);
      console.log("\nProducts that aren't a Good match, and how many get a better option:");
      console.log(`  ${"profile".padEnd(22)} ${"need one".padStart(8)} ${"verified".padStart(9)} ${"any".padStart(5)}   why none`);
      for (const [name, r] of Object.entries(byProfile)) {
        const why = Object.entries(r.empty).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ");
        console.log(`  ${name.padEnd(22)} ${String(r.wantBetter).padStart(8)} ${pct(r.withVerified, r.wantBetter).padStart(9)} ${pct(r.withAny, r.wantBetter).padStart(5)}   ${why}`);
      }
      console.log("\nCategories (products / verified / usable as an option / usable and verified):");
      for (const c of categories) console.log(`  ${c.id.padEnd(20)} ${c.products} / ${c.verified} / ${c.usable} / ${c.usableVerified}`);
      if (gaps.categoriesWithNoUsableProduct.length) console.log(`\nNo usable product at all: ${gaps.categoriesWithNoUsableProduct.join(", ")}`);
      console.log(`\n${options} options offered. Problems: ${problems.length}`);
      for (const x of problems.slice(0, 50)) console.log(`  ${x}`);
    }
    return problems.length ? 1 : 0;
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
