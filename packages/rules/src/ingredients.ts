/**
 * Ingredient-list parser (loophole H4).
 *
 * Labels nest sub-ingredients in brackets: "Seasoning (salt, fish sauce (anchovy, salt)), sugar".
 * A naive split on commas cuts "Seasoning (salt" from "fish sauce)". This parser splits only at
 * top level, keeps the nested text with its parent for display, and also returns a flat list
 * of every ingredient at every depth for allergen matching.
 */

export interface ParsedIngredient {
  /** As displayed, e.g. "Seasoning (salt, fish sauce)". */
  text: string;
  /** The name without brackets or percentages, e.g. "Seasoning". */
  name: string;
  children: ParsedIngredient[];
}

const OPEN = "([{";
const CLOSE = ")]}";

/** Splits at commas/semicolons that are not inside brackets. Unbalanced brackets are tolerated. */
function splitTopLevel(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const c of text) {
    if (OPEN.includes(c)) depth++;
    else if (CLOSE.includes(c)) depth = Math.max(0, depth - 1);
    if (depth === 0 && (c === "," || c === ";")) {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

/** "Wheat flour (62%)" → name "Wheat flour", inner "62%"; "Salt" → name "Salt". */
function splitParent(item: string): { name: string; inner: string[] } {
  let depth = 0;
  let name = "";
  const inner: string[] = [];
  let buf = "";
  for (const c of item) {
    if (OPEN.includes(c)) {
      if (depth > 0) buf += c;
      depth++;
      continue;
    }
    if (CLOSE.includes(c)) {
      depth = Math.max(0, depth - 1);
      if (depth > 0) buf += c;
      else {
        inner.push(buf);
        buf = "";
      }
      continue;
    }
    if (depth > 0) buf += c;
    else name += c;
  }
  if (buf) inner.push(buf);
  return { name: cleanName(name), inner };
}

function cleanName(s: string): string {
  return s
    .replace(/\b\d+(?:[.,]\d+)?\s*%/g, "") // percentages
    .replace(/^\s*(?:and|&)\s+/i, "")
    .replace(/[.*:]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const PREFIX = /^\s*(?:ingredients?|composition|contains)\s*[:：-]\s*/i;
/** A trailing allergy statement is matched as text but isn't an ingredient. */
const ALLERGY_ADVICE = /(?:^|[.;]\s*)(?:allergy advice|allergens?)\s*[:：].*$/is;

function parseItems(text: string, depth: number): ParsedIngredient[] {
  if (depth > 6) return [];
  return splitTopLevel(text).flatMap((item) => {
    const { name, inner } = splitParent(item);
    const children = inner.flatMap((t) => (/^\s*\d+(?:[.,]\d+)?\s*%\s*$/.test(t) ? [] : parseItems(t, depth + 1)));
    if (!name && !children.length) return [];
    // "(contains fish)" with no name of its own: keep the child list under the bracket text.
    return [{ text: item.replace(/\s+/g, " ").trim().replace(/[.]+$/, ""), name: name || children.map((c) => c.name).join(", "), children }];
  });
}

export interface IngredientParse {
  /** Top-level ingredients for display. */
  items: ParsedIngredient[];
  /** Every ingredient name at every depth, in order, for matching. */
  flat: string[];
  /** "Allergy advice: …" text found in the list, if any (matched like a "contains" statement). */
  advice: string;
  /**
   * Precautionary statements found in the text ("May contain traces of nuts", "Made in a
   * factory that also handles peanuts"), joined with ". ". Matched as traces (Caution), not as
   * ingredients (audit M8: Foodinfo and some OFF records only carry them in this text).
   */
  mayContain: string;
}

/**
 * A precautionary allergen statement: from its opening words to the end of the sentence or the
 * bracket it's in, so "Wheat flour (may contain soy), salt" keeps "salt" as an ingredient.
 */
const MAY_CONTAIN =
  /(?<![\p{L}])(?:may (?:also )?contain|may be present|(?:contains? )?traces? of|(?:made|produced|manufactured|packed|processed|prepared) (?:in|on) (?:a |the same )?(?:factory|facility|site|line|premises|plant|equipment|environment))[^.;()[\]{}]*/giu;

export function parseIngredients(raw: string): IngredientParse {
  let text = raw.replace(/\r?\n/g, " ").replace(PREFIX, "");
  const precautions: string[] = [];
  text = text
    .replace(MAY_CONTAIN, (m) => {
      const clean = m.replace(/[\s,:-]+$/u, "").trim();
      if (clean) precautions.push(clean.charAt(0).toUpperCase() + clean.slice(1));
      return " ";
    })
    // A removed statement at the end leaves its full stop behind ("sugar. .").
    .replace(/[\s.;,]+$/u, "");
  let advice = "";
  const m = ALLERGY_ADVICE.exec(text);
  if (m) {
    advice = m[0].replace(/^[.;]\s*/, "").trim();
    text = text.slice(0, m.index);
  }
  const items = parseItems(text, 0);
  const flat: string[] = [];
  const walk = (xs: ParsedIngredient[]) => {
    for (const x of xs) {
      if (x.name) flat.push(x.name);
      walk(x.children);
    }
  };
  walk(items);
  return { items, flat, advice, mayContain: [...new Set(precautions)].join(". ") };
}

/**
 * Text used for allergen matching: every ingredient at every depth, separated so that word
 * boundaries hold, plus the bracket text and any allergy advice. Pieces are joined with ", "
 * (as on a label), so exclusions such as "epa, dha" still see neighbouring sub-ingredients.
 */
export function matchText(ingredients: readonly string[]): string {
  // One product is assessed many times (each need, the general score, the impact preview), so
  // the parsed text is kept for the lists seen most recently.
  const key = ingredients.join("\u0001");
  const hit = matchTexts.get(key);
  if (hit !== undefined) return hit;
  const text = buildMatchText(ingredients);
  if (matchTexts.size > 500) matchTexts.clear();
  matchTexts.set(key, text);
  return text;
}

const matchTexts = new Map<string, string>();

function buildMatchText(ingredients: readonly string[]): string {
  const parts: string[] = [];
  for (const top of ingredients) {
    const p = parseIngredients(top);
    // Without its precautionary statements: "(may contain soy)" is a trace, not an ingredient.
    parts.push(top.replace(MAY_CONTAIN, " "), ...p.flat, p.advice);
  }
  return parts.filter(Boolean).join(", ");
}

/**
 * Every ingredient at every depth, each with the sub-ingredients in its own brackets:
 * "Vegetable oil (sunflower, rapeseed)" gives "Vegetable oil, sunflower, rapeseed", then
 * "sunflower" and "rapeseed". The flat text of matchText loses which bracket a word belongs to;
 * this keeps it, so a word that doesn't say what it is made from ("vegetable oil", "gelatine")
 * can be read together with what its own ingredient says ("(sunflower)", "(beef)").
 */
export function matchNodes(ingredients: readonly string[]): string[] {
  const key = ingredients.join("\u0001");
  const hit = nodeTexts.get(key);
  if (hit !== undefined) return hit;
  const out: string[] = [];
  const walk = (xs: ParsedIngredient[]) => {
    for (const x of xs) {
      const scope = [x.name, ...x.children.map((c) => c.name)].filter(Boolean).join(", ");
      if (scope && !out.includes(scope)) out.push(scope);
      walk(x.children);
    }
  };
  for (const top of ingredients) walk(parseIngredients(top.replace(MAY_CONTAIN, " ")).items);
  if (nodeTexts.size > 500) nodeTexts.clear();
  nodeTexts.set(key, out);
  return out;
}

const nodeTexts = new Map<string, string[]>();

/**
 * Precautionary statements still inside stored ingredient strings or an allergy statement
 * ("Contains wheat. May contain milk"), for records that weren't parsed on the way in.
 */
export function precautionsIn(texts: readonly (string | null | undefined)[]): string {
  const out: string[] = [];
  for (const t of texts) {
    if (!t) continue;
    for (const m of t.matchAll(MAY_CONTAIN)) {
      const clean = m[0].replace(/[\s,:-]+$/u, "").trim();
      if (clean) out.push(clean.charAt(0).toUpperCase() + clean.slice(1));
    }
  }
  return joinPrecautions(...out);
}

/** The stored "may contain" text plus any found in the ingredient text, without repeats. */
export function joinPrecautions(...parts: (string | null | undefined)[]): string {
  const out: string[] = [];
  for (const p of parts) {
    const t = (p ?? "").trim().replace(/[.\s]+$/u, "");
    if (t && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out.join(". ");
}
