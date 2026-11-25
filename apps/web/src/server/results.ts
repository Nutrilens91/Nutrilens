import "server-only";
import {
  adviceFor,
  assess,
  DEFAULT_RULES,
  generalScore,
  lookFor,
  plausibilityIssues,
  recommend,
  wantsBetterOption,
  type Alternative,
  type HealthNeeds,
} from "@nutrilens/rules";
import type { CatalogueProduct, MatchMethod, ResultSnapshot } from "@/lib/catalogue-types";
import { ingredientChips } from "@/lib/view";
import { categoryProducts } from "./catalogue";
import { config } from "./config";
import { Lru, profileHash, resultKey } from "./result-cache";
import { getActiveRules } from "./rules-store";

/**
 * Builds a personal (or general) result: assessment, highlighted ingredients and
 * alternatives. The ranking function never sees offers or prices (C1); offers are joined
 * after ranking (Phase 6).
 */

type Computed = Omit<ResultSnapshot, "method" | "createdAt">;

const g = globalThis as unknown as { __nlResults?: Lru<Computed> };
const cache = (g.__nlResults ??= new Lru<Computed>(1000));

export function hashFor(userId: string | null, needs: HealthNeeds): string {
  return profileHash(config.sessionSecret, userId ?? "guest", needs);
}

/**
 * The product with its plausibility checks run against the rest of its category (fix plan
 * P0-05): a "less sugar" drink with no less sugar than the same brand's regular one is "Data
 * under review".
 */
export function withCategoryChecks(product: CatalogueProduct, category: readonly CatalogueProduct[]): CatalogueProduct {
  const siblings = category.filter((c) => c.id !== product.id).map((c) => ({ name: c.storedName ?? c.name, brand: c.brand, categoryId: c.categoryId, sugars_g: c.nutr.sugars_g }));
  const issues = [...new Set([...(product.dataIssues ?? []), ...plausibilityIssues({ ...product, name: product.storedName ?? product.name }, siblings)])];
  return issues.length === (product.dataIssues ?? []).length ? product : { ...product, dataIssues: issues };
}

export async function buildResult(
  input: CatalogueProduct,
  needs: HealthNeeds,
  userId: string | null,
  method: MatchMethod,
): Promise<ResultSnapshot> {
  const hash = hashFor(userId, needs);
  // Alternatives depend on the rest of the category too, so entries also expire every 5 minutes.
  const rules = await getActiveRules();
  // The engine version too: a published rules version runs with the code's built-in words and
  // effects, so new code with the same published version is a different result (audit M9).
  const key = `${resultKey(input.versionId, `${rules.version}+${DEFAULT_RULES.version}`, hash)}|${Math.floor(Date.now() / 300_000)}`;
  let computed = cache.get(key);
  if (!computed) {
    // Any category product can be a candidate; the engine decides which tier each may go in.
    const candidates = input.categoryId === "uncategorised" ? [] : await categoryProducts(input.categoryId);
    const product = withCategoryChecks(input, candidates);
    const assessment = assess(product, needs, rules);
    const wantsBetter = wantsBetterOption(assessment);
    // One pass over the category: verified options first, then (only when a better option is
    // wanted) products staff haven't checked yet, and the reason when there are none.
    const rec = recommend(product, candidates, needs, rules, { includeUnverified: wantsBetter });
    const brief = (a: Alternative) => ({
      id: a.product.id,
      name: a.product.name,
      brand: a.product.brand,
      score: a.assessment.score ?? 0,
      reasons: a.reasons,
    });
    computed = {
      v: 1,
      product,
      assessment,
      generalScore: generalScore(product, rules),
      chips: ingredientChips(product, needs, rules),
      alternatives: rec.verified.map(brief),
      unverifiedOptions: rec.unverified.map(brief),
      ...(rec.empty ? { noOptions: rec.empty } : {}),
      lookFor: wantsBetter ? lookFor(product, needs, rules).map((x) => x.text) : [],
      advice: wantsBetter ? adviceFor(needs) : [],
      profileHash: hash,
    };
    cache.set(key, computed);
  }
  return { ...computed, method, createdAt: new Date().toISOString() };
}
