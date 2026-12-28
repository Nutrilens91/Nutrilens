import { DEFAULT_RULES, ingredientConflicts, parseIngredients, type HealthNeeds, type ParsedIngredient, type RulesConfig } from "@nutrilens/rules";
import type { IngredientChip } from "./catalogue-types";

/** "regulators(E340ii" → "regulators (E340ii"; "salt" → "Salt" with `first`. Spacing and case only. */
export function tidy(text: string, first = false): string {
  const t = text
    .replace(/([\p{L}\d])([([])/gu, "$1 $2")
    .replace(/,(?=\p{L})/gu, ", ")
    .trim();
  return first ? t.charAt(0).toUpperCase() + t.slice(1) : t;
}

/**
 * The one ingredient a stored name holds, with its sub-ingredients. Null when it can't be shown in
 * parts without losing something: no sub-ingredients, or a "may contain" statement inside it.
 */
function parsed(name: string): ParsedIngredient | null {
  const p = parseIngredients(name);
  const [item] = p.items;
  return p.items.length === 1 && item?.children.length && !p.mayContain && !p.advice ? item : null;
}

/** Short enough to name with its brackets: "sodium caseinate (milk protein)". */
const brief = (n: ParsedIngredient) => n.text.length <= 45 && n.children.every((c) => !c.children.length);

/** Each need alone, so what one need finds never hides what another does. */
function singly(needs: HealthNeeds): HealthNeeds[] {
  return [
    ...needs.sensitivities.map((id) => ({ conditions: [], sensitivities: [id], customAvoid: [] })),
    ...(needs.customAvoid ?? []).map((w) => ({ conditions: [], sensitivities: [], customAvoid: [w] })),
  ];
}

/** The same rules without the "sometimes made from it" words ("creamer" for milk): sure matches only. */
function sureOnly(rules: RulesConfig): RulesConfig {
  const lexicons = Object.fromEntries(Object.entries(rules.lexicons).map(([id, lex]) => [id, { ...lex, possible: [] }]));
  return { ...rules, lexicons: lexicons as unknown as RulesConfig["lexicons"] };
}

/**
 * Which parts of an ingredient conflict with the person's needs, as the texts to name and mark:
 * for "Coffee creamer [glucose syrup, sodium caseinate (milk protein)]" and a milk allergy, only
 * "sodium caseinate (milk protein)". Uses the rules' own check on each part. When no single part
 * conflicts by itself the whole ingredient is named, so a conflict is never lost.
 */
export function conflictParts(name: string, needs: HealthNeeds, rules: RulesConfig = DEFAULT_RULES): string[] {
  const item = parsed(name);
  if (!item) return [name];
  const sure = sureOnly(rules);
  const found = singly(needs).flatMap((need) => {
    const conflicts = (text: string, by = rules) => ingredientConflicts(text, need, by);
    const walk = (n: ParsedIngredient): string[] => {
      if (!n.children.length) return [n.text];
      const bad = n.children.filter((c) => conflicts(c.text));
      if (!bad.length) return [brief(n) ? n.text : n.name];
      // Its own name, read with only the parts that are fine. A name that is only sometimes a
      // conflict ("creamer") gives way to a part that surely is one.
      const fine = n.children.filter((c) => !bad.includes(c)).map((c) => c.text);
      const own = fine.length ? `${n.name} (${fine.join(", ")})` : n.name;
      const itself = conflicts(own) && (conflicts(own, sure) || !bad.some((c) => conflicts(c.text, sure)));
      if (itself && brief(n)) return [n.text];
      return [...(itself ? [n.name] : []), ...bad.flatMap(walk)];
    };
    return conflicts(name) ? walk(item) : [];
  });
  return found.length ? [...new Set(found)] : [item.name];
}

/** Results stored before 2026-12-28 don't say which part conflicts: worked out when the needs are still the same. */
export function withConflictParts(chips: IngredientChip[], needs: HealthNeeds, rules?: RulesConfig): IngredientChip[] {
  return chips.map((c) => (c.conflict && !c.parts && ingredientConflicts(c.name, needs, rules) ? { ...c, parts: conflictParts(c.name, needs, rules) } : c));
}

/** What to call the conflicts of a list, shortest true names, each once. */
export function conflictNames(chips: readonly IngredientChip[]): string[] {
  const names = chips.filter((c) => c.conflict).flatMap((c) => c.parts ?? [parsed(c.name)?.name ?? c.name]);
  const seen = new Set<string>();
  return names.map((n) => tidy(n, true)).filter((n) => !seen.has(n.toLowerCase()) && !!seen.add(n.toLowerCase()));
}

export interface Piece {
  text: string;
  conflict: boolean;
}

export interface CompoundView {
  name: string;
  /** The ingredient's own name conflicts (or it isn't known which part does). */
  conflict: boolean;
  /** Its sub-ingredients as running text, the conflicting ones apart. */
  pieces: Piece[];
}

/** A long ingredient with sub-ingredients, to show as a block. Null for one that reads well as a chip. */
export function compoundView(c: IngredientChip): CompoundView | null {
  const item = parsed(c.name);
  if (!item || c.name.length <= 45) return null;
  const parts = new Set(c.conflict ? (c.parts ?? [item.name]) : []);
  const pieces: Piece[] = [];
  const add = (text: string, conflict = false) => {
    const last = pieces[pieces.length - 1];
    if (last && last.conflict === conflict) last.text += text;
    else pieces.push({ text, conflict });
  };
  const has = (n: ParsedIngredient): boolean => parts.has(n.text) || parts.has(n.name) || n.children.some(has);
  const write = (list: readonly ParsedIngredient[]) =>
    list.forEach((n, i) => {
      if (i) add(", ");
      if (parts.has(n.text) || !n.children.length || !has(n)) return add(tidy(n.text), has(n));
      add(tidy(n.name), parts.has(n.name));
      add(" (");
      write(n.children);
      add(")");
    });
  write(item.children);
  // The parser drops the ingredient's own share ("Seasoning 12% (…)"): put it back.
  const share = /^[^([{]*?(\d+(?:[.,]\d+)?\s*%)/.exec(c.name)?.[1];
  return { name: tidy(share ? `${item.name} ${share}` : item.name, true), conflict: parts.has(item.name) || parts.has(item.text), pieces };
}
