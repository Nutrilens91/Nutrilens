/**
 * The one place a ranking feature is computed (docs/recommender.md). The live /rank request, the
 * feature snapshot stored with a consented impression and the training export all call
 * featuresFor(), so training and serving can never compute a feature differently.
 *
 * Rules:
 * - Every rule-based value (scores, flags) comes from packages/rules. Nothing here, and nothing
 *   in Python, re-implements an allergen or condition check.
 * - No allergy, intolerance or avoid-word ever becomes a feature: the gate handles them, and they
 *   are too identifying to store.
 * - Commercial data can't reach the ranker: ESLint stops this file importing offers or partners.
 * - No "server-only" and no "@/" aliases: scripts/ops/export-training.ts imports it too.
 *
 * The names, in order, are FEATURE_NAMES. services/recommender/feature-names.json is generated
 * from it (`npm run rec:export -w @nutrilens/web -- --feature-names`), and a test in each language fails
 * when the two differ.
 */
import { CONDITIONS, hasValue, type Assessment, type ConditionId, type Eligible, type Product } from "@nutrilens/rules";

/** What the ranker needs from a product beyond the rules engine's Product. */
export type RankedProduct = Product & { nafdac?: string | null; processingGrade?: string | null };

export const BASE_FEATURES = [
  // Health gain: assess() results and label values. Positive is better for the person.
  "score_delta",
  "cand_score",
  "general_delta",
  "cand_general",
  "sugar_delta",
  "salt_delta",
  "saturates_delta",
  "energy_delta",
  "fibre_delta",
  "flags_removed",
  // Substitutability.
  "similarity",
  "same_category",
  "same_brand",
  "pack_ratio",
  "name_likeness",
  // Trust.
  "verified",
  "completeness",
  "has_nafdac",
  "origin_nigeria",
  // Processing (Foodinfo's grade).
  "cand_processing",
  "processing_delta",
  // Popularity.
  "demand_30d_log",
  "saves_log",
] as const;

export const CONDITION_FEATURES = CONDITIONS.map((c) => `cond_${c}` as const);

/** Every feature the app sends, in the order the model's columns are in. */
export const FEATURE_NAMES: readonly string[] = [...BASE_FEATURES, ...CONDITION_FEATURES];

export type Features = Record<string, number | null>;

export interface FeatureLookups {
  /** Cosine similarity to the scanned product, from product_neighbours, by candidate id. */
  similarity: ReadonlyMap<string, number>;
  /** Lookups in the last 30 days (product_demand), by product id. */
  demand: ReadonlyMap<string, number>;
  /** How many people saved it, by product id (small counts arrive as 0: see rec-lookups.ts). */
  saves: ReadonlyMap<string, number>;
}

export const NO_LOOKUPS: FeatureLookups = { similarity: new Map(), demand: new Map(), saves: new Map() };

/**
 * Foodinfo's processing grade as a number: 1 unprocessed, 2 minimally processed, 3 processed,
 * 4 ultra-processed. Null when there is none or it isn't one of those.
 */
export function processingLevel(grade: string | null | undefined): number | null {
  const g = (grade ?? "").trim().toLowerCase();
  if (!g) return null;
  if (/^ultra/.test(g) || g === "4") return 4;
  if (/^minim/.test(g) || g === "2") return 2;
  if (/^unprocessed/.test(g) || g === "1") return 1;
  if (/^processed/.test(g) || g === "3") return 3;
  return null;
}

const round = (n: number) => Math.round(n * 10_000) / 10_000;
const diff = (a: number | null | undefined, b: number | null | undefined) => (hasValue(a) && hasValue(b) ? round(a - b) : null);
const brandKey = (b: string) => b.trim().toLowerCase();

/**
 * The features of one eligible candidate for one scanned product and one person.
 *
 * `base` is the scanned product's assessment for this person and `baseGeneral` its score for
 * someone with no declared needs. `conditions` are the person's declared conditions only.
 */
export function featuresFor(
  scanned: RankedProduct,
  base: Assessment,
  baseGeneral: number | null,
  candidate: Eligible,
  conditions: readonly ConditionId[],
  lookups: FeatureLookups = NO_LOOKUPS,
): Features {
  const q = candidate.product as RankedProduct;
  const score = candidate.assessment.score;
  // As in eligible(): a Caution or unscored scanned product counts as 0 to improve on.
  const baseScore = base.status === "caution" ? 0 : (base.score ?? 0);
  const baseFlags = base.flags ?? [];
  const candFlags = new Set<string>(candidate.assessment.flags ?? []);
  const candProcessing = processingLevel(q.processingGrade);
  const baseProcessing = processingLevel(scanned.processingGrade);
  const declared = new Set<string>(conditions);

  const f: Features = {
    score_delta: score === null ? null : round(score - baseScore),
    cand_score: score,
    general_delta: candidate.general === null ? null : round(candidate.general - (baseGeneral ?? 0)),
    cand_general: candidate.general,
    // Scanned minus candidate: positive means the candidate has less.
    sugar_delta: diff(scanned.nutr.sugars_g, q.nutr.sugars_g),
    salt_delta: diff(scanned.nutr.salt_g, q.nutr.salt_g),
    saturates_delta: diff(scanned.nutr.saturates_g, q.nutr.saturates_g),
    energy_delta: diff(scanned.nutr.energy_kcal, q.nutr.energy_kcal),
    // Candidate minus scanned: positive means the candidate has more fibre.
    fibre_delta: diff(q.fibre_g, scanned.fibre_g),
    flags_removed: baseFlags.filter((x) => !candFlags.has(x)).length,
    similarity: lookups.similarity.get(q.id) ?? null,
    same_category: q.categoryId === scanned.categoryId && q.categoryId !== "uncategorised" ? 1 : 0,
    same_brand: brandKey(q.brand) !== "" && brandKey(q.brand) === brandKey(scanned.brand) ? 1 : 0,
    pack_ratio: q.packSize > 0 && scanned.packSize > 0 ? round(q.packSize / scanned.packSize) : null,
    name_likeness: round(candidate.likeness),
    verified: q.verified ? 1 : 0,
    completeness: q.completeness,
    has_nafdac: q.nafdac ? 1 : 0,
    origin_nigeria: q.origin === "nigeria" ? 1 : 0,
    cand_processing: candProcessing,
    // Scanned minus candidate: positive means the candidate is less processed.
    processing_delta: candProcessing !== null && baseProcessing !== null ? baseProcessing - candProcessing : null,
    demand_30d_log: round(Math.log1p(lookups.demand.get(q.id) ?? 0)),
    saves_log: round(Math.log1p(lookups.saves.get(q.id) ?? 0)),
  };
  for (const c of CONDITIONS) f[`cond_${c}`] = declared.has(c) ? 1 : 0;
  return f;
}
