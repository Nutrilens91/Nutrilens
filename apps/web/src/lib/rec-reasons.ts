/**
 * The one extra reason a learned ranking may add to an option (docs/recommender.md).
 *
 * The model only names a feature ("similarity", "has_nafdac"). The sentence comes from the fixed
 * list below, and each is shown only when the fact it states is true in the product data: a
 * model can't put words, or a number, on the page. Rule-based reasons ("32% less salt per
 * 100 g") still come from packages/rules and are never replaced.
 */

/** 30-day lookups from which "Often looked up on NutriLens" may be said. */
export const OFTEN_LOOKED_UP = 20;

export interface ReasonFacts {
  /** Similarity to the scanned product, when it is a learned neighbour. */
  similarity: number | null;
  /** The floor a cross-category neighbour must reach (RECOMMENDER_MIN_SIMILARITY), or null when unset. */
  similarityFloor: number | null;
  /** Processing level 1 (unprocessed) to 4 (ultra-processed), or null when not on record. */
  candidateProcessing: number | null;
  scannedProcessing: number | null;
  hasNafdac: boolean;
  /** Lookups of the candidate in the last 30 days. */
  demand30d: number;
  /** The person has saved or logged products (the list sent to the service wasn't empty). */
  hasHistory: boolean;
}

const REASONS: Record<string, { text: string; holds: (f: ReasonFacts) => boolean }> = {
  similarity: {
    text: "Close to what you scanned",
    holds: (f) => f.similarity !== null && f.similarityFloor !== null && f.similarity >= f.similarityFloor,
  },
  processing_delta: {
    text: "Less processed",
    holds: (f) => f.candidateProcessing !== null && f.scannedProcessing !== null && f.candidateProcessing < f.scannedProcessing,
  },
  has_nafdac: { text: "NAFDAC number on record", holds: (f) => f.hasNafdac },
  demand_30d_log: { text: "Often looked up on NutriLens", holds: (f) => f.demand30d >= OFTEN_LOOKED_UP },
  taste_score: { text: "Similar to products you saved", holds: (f) => f.hasHistory },
};

/** Every sentence a learned ranking can add. */
export const REC_REASON_TEXTS: readonly string[] = Object.values(REASONS).map((r) => r.text);

/**
 * At most one reason: the first of the model's top features that has a sentence here and whose
 * fact holds. Null when there is none, or when the option already says it.
 */
export function extraReason(topFeatures: readonly string[], facts: ReasonFacts, existing: readonly string[] = []): string | null {
  for (const name of topFeatures) {
    const r = Object.hasOwn(REASONS, name) ? REASONS[name] : undefined;
    if (!r || !r.holds(facts)) continue;
    return existing.includes(r.text) ? null : r.text;
  }
  return null;
}
