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
 * How to read it: "no_category" and "no_usable_data" are catalogue gaps (file the product,
 * add its ingredients and panel); "none_good_enough" means the whole category scores below a
 * Moderate match for that profile; "none_better" means the product is already near the best
 * we have. Options with no reason, or a tier larger than the limit, are bugs.
 */
import { connect, eq, inArray, schema } from "@nutrilens/db";
import {
  assess,
  completenessOf,
  DEFAULT_RULES,
  foreignIngredientLanguage,
  joinPrecautions,
  parseIngredients,
  recommend,
  wantsBetterOption,
  type HealthNeeds,
  type NoOptionsReason,
  type Product,
} from "@nutrilens/rules";

const needs = (conditions: string[] = [], sensitivities: string[] = []): HealthNeeds => ({ conditions, sensitivities, customAvoid: [] }) as unknown as HealthNeeds;

/** One profile per condition, the commonest allergies, and combinations that pull different ways. */
const PROFILES: [string, HealthNeeds][] = [
  ["general", needs()],
  ["hypertension", needs(["hypertension"])],
  ["diabetes", needs(["diabetes"])],
  ["weight", needs(["weight"])],
  ["cholesterol", needs(["cholesterol"])],
  ["heart", needs(["heart"])],
  ["kidney", needs(["kidney"])],
  ["fatty_liver", needs(["fatty_liver"])],
  ["diabetes+hypertension", needs(["diabetes", "hypertension"])],
  ["milk allergy", needs([], ["milk"])],
  ["gluten", needs([], ["gluten"])],
  ["peanut+hypertension", needs(["hypertension"], ["peanut"])],
  ["lactose+diabetes", needs(["diabetes"], ["lactose"])],
];

const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : "-");

async function main(): Promise<number> {
  const url = process.env.DATABASE_URL;
  const dataDir = process.env.DATABASE_DIR;
  if (!url && !dataDir) {
    console.error("Set DATABASE_URL (or DATABASE_DIR for a PGlite copy).");
    return 2;
  }
  const h = await connect({ url, dataDir });
  try {
    const rows = await h.db
      .select({ p: schema.products, v: schema.productVersions })
      .from(schema.products)
      .innerJoin(schema.productVersions, eq(schema.productVersions.id, schema.products.currentVersionId))
      .where(inArray(schema.products.status, ["verified", "unverified"]));

    const products: Product[] = rows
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
        };
      });

    const byCategory = new Map<string, Product[]>();
    for (const p of products) byCategory.set(p.categoryId, [...(byCategory.get(p.categoryId) ?? []), p]);

    const byProfile: Record<string, { wantBetter: number; withVerified: number; withAny: number; empty: Partial<Record<NoOptionsReason, number>> }> = {};
    const problems: string[] = [];
    let options = 0;
    for (const [name, n] of PROFILES) {
      const row = (byProfile[name] = { wantBetter: 0, withVerified: 0, withAny: 0, empty: {} });
      for (const p of products) {
        if (!wantsBetterOption(assess(p, n, DEFAULT_RULES))) continue;
        row.wantBetter++;
        const rec = recommend(p, byCategory.get(p.categoryId) ?? [], n, DEFAULT_RULES);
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
          if (alt.product.categoryId !== p.categoryId || alt.product.kind !== p.kind) problems.push(`${p.id} [${name}]: ${alt.product.id} is another category or kind`);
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
      .sort((a, b) => b.products - a.products);
    const gaps = {
      products: products.length,
      verified: products.filter((p) => p.verified).length,
      uncategorised: byCategory.get("uncategorised")?.length ?? 0,
      categoriesWithNoUsableProduct: categories.filter((c) => !c.usable).map((c) => c.id),
    };
    const report = { rulesVersion: DEFAULT_RULES.version, gaps, byProfile, categories, options, problems };

    if (process.argv.includes("--json")) console.log(JSON.stringify(report, null, 2));
    else {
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
