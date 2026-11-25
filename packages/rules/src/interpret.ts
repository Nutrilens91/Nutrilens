import { findTerms } from "./lexicon";
import { CONDITION_NAMES as SENTENCE_NAMES } from "./names";
import type { ConditionId, SensitivityId } from "./types";
import { avoidConcepts, CONCEPT_GROUPS, sameWord, VOCABULARY, type WordLists } from "./vocabulary";

/**
 * The profile side: what a person's own avoid word means, worked out without a model.
 *
 * The engine only checks concepts and written words (vocabulary.ts), so this never changes a
 * result by itself. It tells the profile form what to say back to the person, who decides:
 *
 * - understood: the word names a concept ("groundnut" is peanut). Nothing to do.
 * - replace:    it is very nearly a name ("penut", "diary"): did you mean that?
 * - member:     it is one item of a ticked-box list ("prawn" is a crustacean, "butter" is milk).
 *               It stays matched as written unless the person chooses the whole list.
 * - condition:  it is a health condition or a nutrient a condition covers ("diabetic", "salt"),
 *               not an ingredient to look for: tick the condition instead.
 * - unknown:    none of these. It is matched as written; the web app may ask its word
 *               interpreter (a model) what it means.
 */
export type AvoidWordReading = { word: string } & (
  | { kind: "understood"; checkedAs: string[] }
  | { kind: "replace"; suggest: string; checkedAs: string[]; why: "spelling" | "meaning" | "kind" }
  | { kind: "member"; sensitivity: SensitivityId; label: string }
  | { kind: "condition"; condition: ConditionId; label: string }
  | { kind: "unclear" }
  | { kind: "unknown" }
);

/** What people type for a condition. "kidney" and "liver" alone are foods, so they aren't here. */
const CONDITION_WORDS: Readonly<Record<ConditionId, readonly string[]>> = {
  hypertension: ["hypertension", "hypertensive", "high blood pressure", "blood pressure", "high bp", "hbp", "salt", "sodium"],
  diabetes: ["diabetes", "diabetic", "high blood sugar", "blood sugar"],
  weight: ["weight loss", "losing weight", "lose weight", "overweight", "obesity", "obese"],
  cholesterol: ["cholesterol", "high cholesterol"],
  heart: ["heart disease", "heart problem", "heart condition", "heart failure"],
  kidney: ["kidney disease", "kidney problem", "kidney failure", "ckd"],
  fatty_liver: ["fatty liver", "nafld", "masld"],
  prediabetes: ["prediabetes", "pre-diabetes", "prediabetic", "borderline diabetes"],
  diabetes_t1: ["type 1 diabetes", "type one diabetes", "t1d", "insulin dependent"],
  pregnancy: ["pregnancy", "pregnant", "expecting a baby"],
  breastfeeding: ["breastfeeding", "breast feeding", "nursing mother", "lactating"],
  infant: ["baby", "babies", "toddler", "infant"],
  sickle_cell: ["sickle cell", "sickle cell disease", "sickle cell anaemia", "sickle cell anemia", "ss genotype", "scd"],
  g6pd: ["g6pd", "g6pd deficiency", "favism"],
  ulcer: ["ulcer", "peptic ulcer", "stomach ulcer", "gastric ulcer"],
  gerd: ["acid reflux", "reflux", "gerd", "heartburn"],
  gout: ["gout", "uric acid", "high uric acid"],
  ibs: ["ibs", "irritable bowel", "irritable bowel syndrome"],
  anaemia: ["anaemia", "anemia", "low blood", "iron deficiency"],
  elderly: ["elderly", "old age", "older adult", "senior"],
  halal: ["halal"],
  vegetarian: ["vegetarian"],
  vegan: ["vegan"],
  low_carb: ["keto", "ketogenic", "low carb", "low-carb"],
};

export function conditionLabel(id: ConditionId): string {
  return SENTENCE_NAMES[id];
}

const fold = (w: string) =>
  w
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Edits between two words, counting two swapped neighbouring letters as one ("diary", "dairy"). */
function editDistance(a: string, b: string): number {
  const width = b.length + 1;
  // One flat table: cell (i, j) is the distance between the first i letters of a and j of b.
  const d = new Array<number>((a.length + 1) * width).fill(0);
  const at = (i: number, j: number) => d[i * width + j] ?? 0;
  for (let i = 0; i <= a.length; i++) d[i * width] = i;
  for (let j = 0; j <= b.length; j++) d[j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(at(i - 1, j) + 1, at(i, j - 1) + 1, at(i - 1, j - 1) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, at(i - 2, j - 2) + 1);
      d[i * width + j] = v;
    }
  return at(a.length, b.length);
}

/**
 * How many edits still count as "the same word, misspelt". Short words are left alone: one
 * letter turns "beet" into "beef" and "fig" into "pig".
 */
function slack(word: string): number {
  return word.length >= 8 ? 2 : word.length >= 5 ? 1 : 0;
}

function nearest<T>(word: string, candidates: readonly { name: string; value: T }[]): { name: string; value: T; d: number } | null {
  const w = fold(word);
  const allowed = slack(w);
  if (!allowed) return null;
  let best: { name: string; value: T; d: number } | null = null;
  for (const c of candidates) {
    const n = fold(c.name);
    // The same first letter: misspellings rarely change it, and other foods usually do.
    if (n[0] !== w[0] || Math.abs(n.length - w.length) > allowed) continue;
    const d = editDistance(w, n);
    if (d > 0 && d <= allowed && (!best || d < best.d)) best = { ...c, d };
  }
  return best;
}

function conditionFor(word: string): ConditionId | null {
  for (const [id, words] of Object.entries(CONDITION_WORDS) as [ConditionId, readonly string[]][]) if (words.some((w) => sameWord(word, w))) return id;
  return null;
}

const CONCEPT_NAMES = [...VOCABULARY.flatMap((c) => c.names), ...Object.keys(CONCEPT_GROUPS)].map((name) => ({ name, value: name }));
const CONDITION_NAMES = (Object.entries(CONDITION_WORDS) as [ConditionId, readonly string[]][]).flatMap(([id, words]) => words.map((name) => ({ name, value: id })));

export function interpretAvoidWord(raw: string, lists: WordLists): AvoidWordReading {
  const word = raw.trim();
  const concepts = avoidConcepts(word);
  if (concepts.length) return { word, kind: "understood", checkedAs: concepts.map((c) => c.label) };

  const condition = conditionFor(word);
  if (condition) return { word, kind: "condition", condition, label: conditionLabel(condition) };

  // One item of a ticked-box list: the whole typed word is one of the list's own words.
  for (const c of VOCABULARY) {
    if (c.list?.kind !== "sensitivity") continue;
    const w = lists(c.list);
    // Plain words only: the joined-spelling patterns ("*fish") would make "shelfish" a fish.
    const terms = w ? w.terms.filter((t) => !t.includes("*")) : [];
    if (w && findTerms(word, terms, w.exclusions).some((hit) => sameWord(word, hit))) return { word, kind: "member", sensitivity: c.list.id, label: c.label };
  }

  const name = nearest(word, CONCEPT_NAMES);
  if (name) {
    const meant = avoidConcepts(name.value);
    const everyday = meant.length === 1 ? meant[0]?.names[0] : undefined;
    // Two edits from a concept's less common name ("arachide" to "arachis"): more likely the
    // same word in another language than a typo, so offer the everyday name ("peanut"). One
    // edit is a typo ("diary" for "dairy"): offer the word they meant.
    if (name.d > 1 && everyday && !sameWord(everyday, name.value)) return { word, kind: "replace", suggest: everyday, checkedAs: meant.map((c) => c.label), why: "meaning" };
    return { word, kind: "replace", suggest: name.value, checkedAs: meant.map((c) => c.label), why: "spelling" };
  }
  const misspeltCondition = nearest(word, CONDITION_NAMES);
  if (misspeltCondition) return { word, kind: "condition", condition: misspeltCondition.value, label: conditionLabel(misspeltCondition.value) };

  return { word, kind: "unknown" };
}

export function interpretAvoidWords(words: readonly string[], lists: WordLists): AvoidWordReading[] {
  return words.filter((w) => w.trim()).map((w) => interpretAvoidWord(w, lists));
}
