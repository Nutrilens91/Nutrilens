import { assess, generalLabel, generalScore } from "./assess";
import type { AssessmentStatus, HealthNeeds, Product, RulesConfig } from "./types";
import { CONDITION_NAMES, SENSITIVITY_NAMES } from "./advice";
import { CONDITIONS, SENSITIVITIES } from "./types";

/**
 * Impact preview for a rules change (A4): before a new rules version is published, show how
 * many products change result, per health need. Run against every live product.
 */

export interface ProfileImpact {
  /** e.g. "sensitivity:soy", "condition:diabetes", "general". */
  key: string;
  label: string;
  changed: number;
  /** Changes that make results stricter (e.g. scored → caution, caution → not suitable). */
  stricter: number;
  looser: number;
  examples: { productId: string; name: string; before: string; after: string }[];
}

export interface ImpactReport {
  products: number;
  profiles: ProfileImpact[];
  /** Products whose general (public) rating label changes. */
  generalChanged: number;
}

const RANK: Record<AssessmentStatus, number> = { scored: 0, insufficient: 1, not_assessed: 1, caution: 2, not_suitable: 3 };

function describe(status: AssessmentStatus, score: number | null): string {
  if (status === "not_suitable") return "Not suitable";
  if (status === "caution") return "Caution";
  if (status === "insufficient") return "Not enough data";
  if (status === "not_assessed") return "Not rated";
  return `${score}%`;
}

export function profilesToCheck(): { key: string; label: string; needs: HealthNeeds }[] {
  return [
    ...SENSITIVITIES.map((s) => ({ key: `sensitivity:${s}`, label: SENSITIVITY_NAMES[s], needs: { conditions: [], sensitivities: [s] } })),
    ...CONDITIONS.map((c) => ({ key: `condition:${c}`, label: CONDITION_NAMES[c], needs: { conditions: [c], sensitivities: [] } })),
  ];
}

export function rulesImpact(products: readonly Product[], before: RulesConfig, after: RulesConfig, maxExamples = 5): ImpactReport {
  const profiles: ProfileImpact[] = [];
  for (const prof of profilesToCheck()) {
    const row: ProfileImpact = { key: prof.key, label: prof.label, changed: 0, stricter: 0, looser: 0, examples: [] };
    for (const p of products) {
      const a = assess(p, prof.needs, before);
      const b = assess(p, prof.needs, after);
      // A score move of under 5 points isn't worth a reviewer's attention.
      const scoreMoved = a.status === "scored" && b.status === "scored" && Math.abs((a.score ?? 0) - (b.score ?? 0)) >= 5;
      if (a.status === b.status && !scoreMoved) continue;
      row.changed++;
      const delta = RANK[b.status] - RANK[a.status] || (a.score ?? 0) - (b.score ?? 0);
      if (delta > 0) row.stricter++;
      else row.looser++;
      if (row.examples.length < maxExamples)
        row.examples.push({ productId: p.id, name: p.name, before: describe(a.status, a.score), after: describe(b.status, b.score) });
    }
    profiles.push(row);
  }
  const generalChanged = products.filter((p) => generalLabel(generalScore(p, before)) !== generalLabel(generalScore(p, after))).length;
  return { products: products.length, profiles, generalChanged };
}
