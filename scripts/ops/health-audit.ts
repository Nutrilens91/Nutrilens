/**
 * Health audit of the whole live catalogue: how every product is assessed for each condition,
 * which ingredient signals fire, how water is treated, and which data gaps stop products
 * being assessed. Read-only. Run after a rules change or a big import.
 *
 *   DATABASE_URL=<db> npm run catalogue:health-audit -w @nutrilens/web
 *   DATABASE_DIR="$PWD/apps/web/.data/dev" npm run catalogue:health-audit -w @nutrilens/web   # stop `npm run dev` first
 *
 * Add --json for a machine-readable report.
 */
import { connect, eq, inArray, schema } from "@nutrilens/db";
import {
  assess,
  classifyWater,
  completenessOf,
  CONDITIONS,
  DEFAULT_RULES,
  matchLabel,
  joinPrecautions,
  parseIngredients,
  type ConditionId,
  type HealthNeeds,
  type Product,
} from "@nutrilens/rules";

const needsFor = (c: ConditionId | null): HealthNeeds => ({ conditions: c ? [c] : [], sensitivities: [], customAvoid: [] });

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

    const count = <T extends string>(xs: T[]) => xs.reduce<Record<string, number>>((t, x) => ((t[x] = (t[x] ?? 0) + 1), t), {});
    const byNeed: Record<string, Record<string, number>> = {};
    const signals: Record<string, number> = {};
    for (const c of [null, ...CONDITIONS]) {
      const labels: string[] = [];
      for (const p of products) {
        const a = assess(p, needsFor(c), DEFAULT_RULES);
        labels.push(matchLabel(a));
        for (const f of a.flags ?? []) signals[`${f} (${c ?? "general"})`] = (signals[`${f} (${c ?? "general"})`] ?? 0) + 1;
      }
      byNeed[c ?? "general"] = count(labels);
    }
    const water = products.flatMap((p) => {
      const w = classifyWater(p);
      return w ? [{ id: p.id, name: p.name, type: w.type, general: matchLabel(assess(p, needsFor(null))) }] : [];
    });
    const gaps = {
      products: products.length,
      noIngredients: products.filter((p) => !p.ingredients.length).length,
      incompletePanel: products.filter((p) => Object.values(p.nutr).some((v) => v === null)).length,
      uncategorised: products.filter((p) => p.categoryId === "uncategorised").length,
      noFibre: products.filter((p) => p.fibre_g === null || p.fibre_g === undefined).length,
      verified: products.filter((p) => p.verified).length,
    };
    const report = { rulesVersion: DEFAULT_RULES.version, gaps, byNeed, signals, water };

    if (process.argv.includes("--json")) console.log(JSON.stringify(report, null, 2));
    else {
      console.log(`Rules ${report.rulesVersion}: ${gaps.products} live products (${gaps.verified} verified)`);
      console.log(`Data gaps: ${gaps.noIngredients} no ingredients, ${gaps.incompletePanel} incomplete panel, ${gaps.uncategorised} uncategorised, ${gaps.noFibre} no fibre`);
      console.log("\nResult by need:");
      for (const [n, t] of Object.entries(byNeed)) console.log(`  ${n.padEnd(13)} ${Object.entries(t).map(([k, v]) => `${k} ${v}`).join(", ")}`);
      console.log("\nIngredient signals that changed a result:");
      for (const [k, v] of Object.entries(signals).sort((a, b) => b[1] - a[1])) console.log(`  ${k}: ${v}`);
      console.log(`\nWater products (${water.length}):`);
      for (const w of water) console.log(`  ${w.name} [${w.type}] → ${w.general}`);
    }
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
