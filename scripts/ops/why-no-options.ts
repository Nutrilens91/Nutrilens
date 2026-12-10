/**
 * Why does this product get no better option? Read-only. For each product matching a search
 * term, and one set of health needs, prints what the result page would offer and, for every
 * other product in its category and its related categories, the stage of the gate that removed
 * it (packages/rules/src/alternatives.ts: pool, usable data, the person's checks, good enough,
 * better).
 *
 *   DATABASE_URL=<db> npm run catalogue:why-no-options -w @nutrilens/web -- indomie milo
 *   ... -- "golden penny mayonnaise" --conditions hypertension,diabetes --allergies peanut
 *   ... -- nutzy --guest          (no needs: what a guest sees)
 *
 * Default needs: high blood pressure, type 2 diabetes and a peanut allergy (the audit profile).
 * Goes through the app's own catalogue code, so a product reads here as it does on the site.
 */
import {
  assess,
  conditionLimitFailures,
  eligible,
  foreignIngredientLanguage,
  generalLabel,
  generalScore,
  isSugaryDrink,
  NO_NEEDS,
  recommend,
  relatedOptions,
  RELATED_CATEGORIES,
  matchLabel,
  wantsBetterOption,
  type HealthNeeds,
  type Product,
  type RulesConfig,
} from "@nutrilens/rules";
import { categoryProducts, searchProducts, swapCandidates } from "../../apps/web/src/server/catalogue";
import { withCategoryChecks } from "../../apps/web/src/server/results";
import { getActiveRules } from "../../apps/web/src/server/rules-store";

const SENSITIVITY = new Set(["allergen", "custom_avoid", "intolerance", "trace", "possible"]);

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** The first stage that removes `q` as an option for `product`, in the gate's own order. */
function dropped(product: Product, q: Product, needs: HealthNeeds, rules: RulesConfig, sameCategoryOnly: boolean): string {
  if (q.id === product.id) return "";
  if (sameCategoryOnly && q.categoryId !== product.categoryId) return "pool: another category";
  if (q.kind !== product.kind) return `pool: a ${q.kind}, the scanned product is a ${product.kind}`;
  if (q.demo) return "pool: demo record";
  if (q.soldInNigeria === false) return "pool: not sold in Nigeria";
  if (q.completeness < rules.alternativeMinCompleteness) {
    const gaps = [
      !q.brand.trim() && "brand",
      !(q.packSize > 0) && "pack size",
      !q.ingredients.length && "ingredients",
      Object.values(q.nutr).some((v) => v === null) && "a full nutrition panel",
      (!q.categoryId || q.categoryId === "uncategorised") && "category",
    ].filter(Boolean);
    return `data: completeness ${q.completeness}, needs ${rules.alternativeMinCompleteness} (missing ${gaps.join(", ")})`;
  }
  if (!q.ingredients.length) return "data: no ingredients";
  if (foreignIngredientLanguage(q.ingredients)) return "data: ingredients not in English";
  const a = assess(q, needs, rules);
  if (a.underReview) return "checks: data under review";
  if (a.status !== "scored" || a.score === null) {
    const why = a.evidence.find((e) => SENSITIVITY.has(e.code) || e.code === "missing" || e.code === "origin")?.text ?? a.evidence[0]?.text ?? "";
    return `checks: ${matchLabel(a)}${why ? ` (${why.slice(0, 110)})` : ""}`;
  }
  const limits = conditionLimitFailures(q, needs, rules);
  const base = assess(product, needs, rules);
  // A near match ("Better, but not a perfect match") is judged on scores: show them.
  if (limits.length) return `checks: ${a.score}% for this person against ${base.score ?? "no score"}, general ${generalScore(q, rules)} against ${generalScore(product, rules)}. ${limits.join("; ").slice(0, 150)}`;
  const unscored = base.score === null;
  const min = unscored ? 75 : 50;
  if (a.score < min) return `not good enough: ${a.score}, needs ${min}${unscored ? " (the scanned product has no score)" : ""}`;
  if (unscored && isSugaryDrink(q)) return "not good enough: a sugary drink";
  const baseScore = base.status === "caution" ? 0 : (base.score ?? 0);
  if (a.score < baseScore + rules.alternativeMargin) return `not better: ${a.score} against ${baseScore}, needs +${rules.alternativeMargin}`;
  const g = generalScore(q, rules);
  const bg = generalScore(product, rules);
  if (base.score !== null && bg !== null && (g === null || g < bg)) return `not better: general rating ${g ?? "none"} is below ${bg}`;
  return "";
}

async function main(): Promise<number> {
  const terms = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && !(all[i - 1] ?? "").match(/^--(conditions|allergies|max)$/));
  if (!terms.length) {
    console.error('Give one or more search terms, e.g.: -- indomie "golden penny mayonnaise"');
    return 2;
  }
  const guest = process.argv.includes("--guest");
  const needs: HealthNeeds = guest
    ? NO_NEEDS
    : ({
        conditions: (arg("conditions") ?? "hypertension,diabetes").split(",").filter(Boolean),
        sensitivities: (arg("allergies") ?? "peanut").split(",").filter(Boolean),
        customAvoid: [],
      } as unknown as HealthNeeds);
  const max = Number(arg("max") ?? 3);
  const rules = await getActiveRules();
  console.log(`Rules ${rules.version}. Needs: ${guest ? "none (guest)" : `${needs.conditions.join(", ") || "no conditions"}; ${needs.sensitivities.join(", ") || "no allergies"}`}\n`);

  for (const term of terms) {
    const found = (await searchProducts(term, undefined, max, { includeForeign: true })).products.slice(0, max);
    if (!found.length) console.log(`"${term}": no product found.\n`);
    for (const input of found) {
      const category = input.categoryId === "uncategorised" ? [] : await categoryProducts(input.categoryId);
      const product = withCategoryChecks(input, category);
      const a = assess(product, needs, rules);
      const general = generalScore(product, rules);
      console.log(`== ${product.name} (${product.brand}) [${product.id}] · ${product.categoryId} · ${product.kind}`);
      console.log(`   For this person: ${matchLabel(a)}${a.score !== null ? ` ${a.score}%` : ""}. General: ${generalLabel(general, product)}${general !== null ? ` ${general}` : ""}.`);
      if (!wantsBetterOption(a)) {
        console.log("   A better option isn't wanted for this result.\n");
        continue;
      }
      const swaps = isSugaryDrink(product) ? await swapCandidates() : [];
      const rec = recommend(product, category, needs, rules, { swapCandidates: swaps });
      const gate = eligible(product, category, needs, rules);
      const f = gate.funnel;
      console.log(`   Category: ${category.length} products → pool ${f.pool} → usable ${f.usable} → pass checks ${f.passChecks} → good enough ${f.goodEnough} → better ${f.better}${gate.empty ? `  (${gate.empty})` : ""}`);
      const show = (label: string, xs: { product: Product; assessment: { score: number | null } }[]) =>
        console.log(`   ${label}: ${xs.length ? xs.map((x) => `${x.product.name} (${x.assessment.score})`).join("; ") : "none"}`);
      show("Options", [...rec.verified, ...rec.unverified]);
      show("Better, but not a perfect match", rec.nearMatches);
      show("Swaps", rec.swaps);
      const relatedIds = RELATED_CATEGORIES[product.categoryId] ?? [];
      const related = (await Promise.all(relatedIds.map((id) => categoryProducts(id)))).flat();
      show(`Related categories (${relatedIds.join(", ") || "none set"}; ${related.length} products)`, relatedOptions(product, related, needs, rules, 3));

      const tally = new Map<string, string[]>();
      const note = (q: Product, why: string) => {
        if (!why) return;
        const key = why.split(":")[0]!;
        tally.set(key, [...(tally.get(key) ?? []), `${q.name} [${q.categoryId}]: ${why.slice(key.length + 2)}`]);
      };
      for (const q of category) note(q, dropped(product, q, needs, rules, true));
      for (const q of related) note(q, dropped(product, q, needs, rules, false));
      for (const [stage, lines] of tally) {
        console.log(`   Removed at "${stage}": ${lines.length}`);
        for (const l of lines.slice(0, 12)) console.log(`     - ${l}`);
        if (lines.length > 12) console.log(`     … and ${lines.length - 12} more`);
      }
      console.log("");
    }
  }
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
