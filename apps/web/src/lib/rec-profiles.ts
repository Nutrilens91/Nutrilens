import type { HealthNeeds } from "@nutrilens/rules";

/**
 * The profiles the recommendation audit runs and staff grade options for (docs/recommender.md):
 * one per condition, the commonest allergies, and combinations that pull different ways.
 * `key` is stored with each judgment (rec_judgments.profile_key), so never rename one.
 *
 * No "@/" imports: scripts/ops reads this file too.
 */
export interface RecProfile {
  key: string;
  label: string;
  needs: HealthNeeds;
}

const needs = (conditions: string[] = [], sensitivities: string[] = []): HealthNeeds => ({ conditions, sensitivities, customAvoid: [] }) as unknown as HealthNeeds;

export const REC_PROFILES: readonly RecProfile[] = [
  { key: "general", label: "general", needs: needs() },
  { key: "hypertension", label: "hypertension", needs: needs(["hypertension"]) },
  { key: "diabetes", label: "diabetes", needs: needs(["diabetes"]) },
  { key: "weight", label: "weight", needs: needs(["weight"]) },
  { key: "cholesterol", label: "cholesterol", needs: needs(["cholesterol"]) },
  { key: "heart", label: "heart", needs: needs(["heart"]) },
  { key: "kidney", label: "kidney", needs: needs(["kidney"]) },
  { key: "fatty_liver", label: "fatty_liver", needs: needs(["fatty_liver"]) },
  { key: "diabetes_hypertension", label: "diabetes+hypertension", needs: needs(["diabetes", "hypertension"]) },
  { key: "milk_allergy", label: "milk allergy", needs: needs([], ["milk"]) },
  { key: "gluten", label: "gluten", needs: needs([], ["gluten"]) },
  { key: "peanut_hypertension", label: "peanut+hypertension", needs: needs(["hypertension"], ["peanut"]) },
  { key: "lactose_diabetes", label: "lactose+diabetes", needs: needs(["diabetes"], ["lactose"]) },
];

export const recProfile = (key: string): RecProfile | undefined => REC_PROFILES.find((p) => p.key === key);

/** Grades staff give a candidate as a substitute for the scanned product. */
export const GRADES = [
  { grade: 3, label: "Good swap", hint: "I'd happily take this instead." },
  { grade: 2, label: "Fair swap", hint: "Same kind of thing; not what I'd pick first." },
  { grade: 1, label: "Poor swap", hint: "Related, but it wouldn't replace it." },
  { grade: 0, label: "Not a swap", hint: "A different thing altogether." },
] as const;
