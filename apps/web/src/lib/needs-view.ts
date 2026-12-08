import { CONDITION_TITLES, type ConditionId, type HealthNeeds } from "@nutrilens/rules";
import { DIABETES_CONDITIONS } from "@/server/validate";
import { SENSITIVITY_LABEL } from "./messages";

/**
 * Presentation helpers for health needs (UX audit 2026-11-28). Pure: used by the needs editor
 * (a client component) and by Home, and unit-tested.
 */

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

/** The editor's search box: does this visible label match what was typed? Every word must appear. */
export function labelMatches(label: string, query: string): boolean {
  const q = fold(query);
  if (!q) return true;
  const text = fold(label);
  return q.split(" ").every((w) => text.includes(w));
}

export const isDiabetesCondition = (c: string): boolean => (DIABETES_CONDITIONS as readonly string[]).includes(c);

/**
 * At most one diabetes option. A profile saved before the rule may hold two: the first one in
 * the saved order is kept (so nothing silently becomes stricter), and `dropped` lists the rest
 * so the editor can say what changed. Nothing is saved until the person changes something.
 */
export function oneDiabetes(conditions: readonly string[]): { conditions: string[]; kept: string | null; dropped: string[] } {
  const kept = conditions.find(isDiabetesCondition) ?? null;
  const dropped = [...new Set(conditions.filter((c) => isDiabetesCondition(c) && c !== kept))];
  return { conditions: conditions.filter((c) => !isDiabetesCondition(c) || c === kept), kept, dropped };
}

/** Sets the one diabetes option ("" = none of these), leaving every other condition as it was. */
export function withDiabetes(conditions: readonly string[], choice: string): string[] {
  const rest = conditions.filter((c) => !isDiabetesCondition(c));
  return choice && isDiabetesCondition(choice) ? [...rest, choice] : rest;
}

/** "Peanut / groundnut" from "Peanut / groundnut", "Tree nuts" from "Tree nuts (cashew, almond…)". */
function shortSensitivity(id: string): string {
  const label = SENSITIVITY_LABEL[id];
  if (!label) return "A saved need NutriLens can't read";
  return label.replace(/\s*\(.*\)\s*$/, "").replace(/:.*$/, "");
}

/**
 * Home's "your health needs" chips, e.g. ["High blood pressure", "Diabetes", "Peanut / groundnut"].
 * Conditions first, then allergies and intolerances, then the person's own words.
 */
export function needsChips(needs: HealthNeeds): string[] {
  const out: string[] = [];
  for (const c of needs.conditions) out.push(CONDITION_TITLES[c as ConditionId] ?? "A saved need NutriLens can't read");
  for (const s of needs.sensitivities) out.push(shortSensitivity(s));
  for (const w of needs.customAvoid ?? []) out.push(w);
  return [...new Set(out)];
}
