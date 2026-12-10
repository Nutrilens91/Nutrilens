import "server-only";
import {
  adviceFor,
  assess,
  DEFAULT_RULES,
  eligible,
  generalScore,
  isSugaryDrink,
  lookFor,
  plausibilityIssues,
  present,
  RELATED_CATEGORIES,
  relatedOptions,
  wantsBetterOption,
  type Alternative,
  type Eligible,
  type EligibleResult,
  type HealthNeeds,
} from "@nutrilens/rules";
import type { CatalogueProduct, MatchMethod, OptionBrief, ResultSnapshot } from "@/lib/catalogue-types";
import { foodinfoImageUrl } from "@/lib/foodinfo-image";
import { extraReason } from "@/lib/rec-reasons";
import { ingredientChips } from "@/lib/view";
import { track } from "./analytics";
import { categoryProducts, neighbourProducts, swapCandidates } from "./catalogue";
import { config } from "./config";
import { featuresFor, NO_LOOKUPS, processingLevel, type FeatureLookups, type Features } from "./rec-features";
import { featureLookups, liveModels } from "./rec-lookups";
import { orderEligible, rankerModeFor } from "./recommender";
import { Lru, profileHash, resultKey } from "./result-cache";
import { getActiveRules } from "./rules-store";

/**
 * Builds a personal (or general) result: assessment, highlighted ingredients and
 * alternatives. The ranking function never sees offers or prices (C1); offers are joined
 * after ranking (Phase 6).
 *
 * Options (docs/recommender.md): the rules engine's gate, eligible(), decides which products may
 * be offered; what orders them is the rule sort or, with RECOMMENDER=ml, the recommender service
 * with the rule sort as its fallback; present() then drops anything the gate didn't allow. With
 * RECOMMENDER unset nothing here calls the service or reads its tables.
 */

/** The pack picture for an option card: only Foodinfo imports carry one. */
const pictureOf = (p: Partial<CatalogueProduct>) => (p.source === "foodinfo" ? foodinfoImageUrl(p.imageUrl) : null);

type Computed = Omit<ResultSnapshot, "method" | "createdAt">;
/** A result, and (when asked for) the ranking features of each option it offers, by product id. */
interface Cached {
  computed: Computed;
  features: Record<string, Features> | null;
}

const g = globalThis as unknown as { __nlResults?: Lru<Cached> };
const cache = (g.__nlResults ??= new Lru<Cached>(1000));

/** Tests only. */
export const clearResultCache = () => cache.clear();

export interface BuildOptions {
  /** The person's last saved or eaten product ids, newest first (sent to the service only). */
  history?: readonly string[];
  /** Also return the ranking features of the options offered (for a consented impression). */
  features?: boolean;
}

export interface DetailedResult {
  snapshot: ResultSnapshot;
  /** Features of the offered options by product id; null unless asked for. */
  features: Record<string, Features> | null;
}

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

/**
 * Everything the rules engine would allow as an option for this product and these needs, from
 * the category and every learned neighbour, each with its feature vector: what staff grade on
 * the judgments page and what the training export describes. No ranking service involved.
 */
export async function widePool(input: CatalogueProduct, needs: HealthNeeds): Promise<{ product: CatalogueProduct; gate: EligibleResult; featuresOf: (e: Eligible) => Features }> {
  const rules = await getActiveRules();
  const category = input.categoryId === "uncategorised" ? [] : await categoryProducts(input.categoryId);
  const product = withCategoryChecks(input, category);
  const near = await neighbourProducts(product.id, 0).catch(() => []);
  const seen = new Set(category.map((c) => c.id));
  const added = near.map((n) => n.product).filter((p) => !seen.has(p.id));
  const gate = eligible(product, added.length ? [...category, ...added] : category, needs, rules, { pool: added.length ? "wide" : "category" });
  const lookups = gate.eligible.length ? await featureLookups(product.id, gate.eligible.map((e) => e.product.id)).catch(() => NO_LOOKUPS) : NO_LOOKUPS;
  const general = generalScore(product, rules);
  return { product, gate, featuresOf: (e) => featuresFor(product, gate.base, general, e, needs.conditions, lookups) };
}

export async function buildResult(
  input: CatalogueProduct,
  needs: HealthNeeds,
  userId: string | null,
  method: MatchMethod,
  opts: BuildOptions = {},
): Promise<ResultSnapshot> {
  return (await buildResultDetailed(input, needs, userId, method, opts)).snapshot;
}

export async function buildResultDetailed(
  input: CatalogueProduct,
  needs: HealthNeeds,
  userId: string | null,
  method: MatchMethod,
  opts: BuildOptions = {},
): Promise<DetailedResult> {
  const hash = hashFor(userId, needs);
  // Alternatives depend on the rest of the category too, so entries also expire every 5 minutes.
  const rules = await getActiveRules();
  const mode = rankerModeFor(userId);
  const wantFeatures = mode === "ml" || !!opts.features;
  // A learned neighbour from another category is a candidate only above a floor chosen from the
  // staff judgments. No floor set: candidates stay in the category.
  const floor = mode === "ml" ? config.recommenderMinSimilarity : null;
  // The recommender mode and the live model versions are part of the key, next to the rules
  // version: a promoted model, or a switch back to the rules, is a different result.
  const models = mode === "ml" ? await liveModels() : null;
  const recKey = `${models ? `|ml:${models.ranker ?? "-"}:${models.substitutes ?? "-"}:${floor ?? "-"}` : ""}${wantFeatures ? "|f" : ""}`;
  // The engine version too: a published rules version runs with the code's built-in words and
  // effects, so new code with the same published version is a different result (audit M9).
  const key = `${resultKey(input.versionId, `${rules.version}+${DEFAULT_RULES.version}`, hash)}${recKey}|${Math.floor(Date.now() / 300_000)}`;
  let hit = cache.get(key);
  if (!hit) {
    // Any category product can be a candidate; the engine decides which tier each may go in.
    const category = input.categoryId === "uncategorised" ? [] : await categoryProducts(input.categoryId);
    const product = withCategoryChecks(input, category);
    const assessment = assess(product, needs, rules);
    const wantsBetter = wantsBetterOption(assessment);
    // A sugary drink is offered water and unsweetened drinks from any category (fix list 2026-11-28 P0-1).
    const swapCandidatesList = wantsBetter && isSugaryDrink(product) ? await swapCandidates() : [];

    // Candidates: the category, plus (learned ranking only) the neighbours above the floor.
    let candidates: readonly CatalogueProduct[] = category;
    let pool: "category" | "wide" = "category";
    if (floor !== null && wantsBetter) {
      const near = await neighbourProducts(product.id, floor).catch(() => []);
      const seen = new Set(category.map((c) => c.id));
      const added = near.map((n) => n.product).filter((p) => !seen.has(p.id));
      if (added.length) {
        candidates = [...category, ...added];
        pool = "wide";
      }
    }

    // The gate: the only place a product becomes offerable.
    const gate = eligible(product, candidates, needs, rules, { pool });
    let lookups: FeatureLookups = NO_LOOKUPS;
    if (wantFeatures && gate.eligible.length)
      lookups = await featureLookups(product.id, gate.eligible.map((e) => e.product.id)).catch(() => NO_LOOKUPS);
    const general = generalScore(product, rules);
    const featuresOf = (e: Eligible) => featuresFor(product, gate.base, general, e, needs.conditions, lookups);
    const history = opts.history ?? [];

    // The order: the rule sort, or the service's when it gave a valid one.
    const ord = await orderEligible(gate, mode, { scanned: { id: product.id, kind: product.kind }, conditions: needs.conditions, history, features: featuresOf });
    if (ord.fallback) track(`rec.fallback.${ord.fallback}`);
    else if (ord.ranker !== "rules") track("rec.served.ml");

    // One pass: verified options first, then (only when a better option is wanted) products
    // staff haven't checked yet, and the reason when there are none.
    const rec = present(product, gate, ord.ordered, needs, rules, { includeUnverified: wantsBetter, swapCandidates: swapCandidatesList });
    // Nothing at all from its own category (no option, near match or swap): the closest thing
    // from a related category, through the same gate, said to be a different kind of product
    // (live check 2026-12-10: Indomie and a mayonnaise were left with nothing).
    let nearMatches = rec.nearMatches;
    if (wantsBetter && !rec.verified.length && !rec.unverified.length && !nearMatches.length && !rec.swaps.length) {
      const relatedIds = RELATED_CATEGORIES[product.categoryId] ?? [];
      const related = (await Promise.all(relatedIds.map((id) => categoryProducts(id).catch(() => [])))).flat();
      nearMatches = relatedOptions(product, related, needs, rules, 3);
      if (nearMatches.length) track("rec.related_category");
    }
    const brief = (a: Alternative): OptionBrief => ({
      id: a.product.id,
      name: a.product.name,
      brand: a.product.brand,
      score: a.assessment.score ?? 0,
      reasons: a.reasons,
      verified: a.product.verified,
      image: pictureOf(a.product as Partial<CatalogueProduct>),
      ...(a.shortfall ? { shortfall: a.shortfall } : {}),
    });
    // A learned ranking may add one reason from a fixed list, checked against the product data.
    const option = (a: Alternative): OptionBrief => {
      const b = brief(a);
      const top = ord.top.get(a.product.id);
      if (!top?.length) return b;
      const q = a.product as Partial<CatalogueProduct>;
      const extra = extraReason(
        top,
        {
          similarity: lookups.similarity.get(a.product.id) ?? null,
          similarityFloor: floor,
          candidateProcessing: processingLevel(q.processingGrade),
          scannedProcessing: processingLevel(product.processingGrade),
          hasNafdac: !!q.nafdac,
          demand30d: lookups.demand.get(a.product.id) ?? 0,
          hasHistory: history.length > 0,
        },
        b.reasons,
      );
      return extra ? { ...b, reasons: [...b.reasons, extra] } : b;
    };
    const offered = [...rec.verified, ...rec.unverified];
    const byId = new Map(gate.eligible.map((e) => [e.product.id, e]));
    hit = {
      computed: {
        v: 1,
        product,
        assessment,
        generalScore: general,
        chips: ingredientChips(product, needs, rules),
        alternatives: rec.verified.map(option),
        unverifiedOptions: rec.unverified.map(option),
        ...(rec.empty ? { noOptions: rec.empty } : {}),
        // Near matches and swaps stay on the rule order.
        nearMatches: wantsBetter ? nearMatches.map(brief) : [],
        swaps: rec.swaps.map(brief),
        lookFor: wantsBetter ? lookFor(product, needs, rules).map((x) => x.text) : [],
        advice: wantsBetter ? adviceFor(needs) : [],
        ranker: ord.ranker,
        profileHash: hash,
      },
      features: wantFeatures ? Object.fromEntries(offered.flatMap((a) => (byId.has(a.product.id) ? [[a.product.id, featuresOf(byId.get(a.product.id)!)]] : []))) : null,
    };
    cache.set(key, hit);
  }
  return { snapshot: { ...hit.computed, method, createdAt: new Date().toISOString() }, features: opts.features ? hit.features : null };
}
