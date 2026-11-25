/**
 * Term matching for allergens, intolerances and user "avoid" words.
 *
 * - Case- and accent-insensitive ("Ẹ̀dẹ" matches "ede").
 * - Whole words only ("crayfish" does not match "fish"), with optional -s/-es plurals.
 * - Joined spellings: a term written "wheat*" matches any word that starts with "wheat"
 *   ("wheatflour"), and "*wheat" any word that ends with it ("wholewheat"). Labels often
 *   run words together, so the lexicons list these for their core words.
 * - Exclusion phrases are removed first ("coconut milk" never matches "milk"). Their joined
 *   and hyphenated forms are removed too ("coconutmilk", "coconut-milk").
 * - Negated mentions are removed next: "peanut-free", "peanut free", "contains no milk",
 *   "free from egg", "without soy", "no added milk". Only the one word directly negated is
 *   removed, so "free from milk, egg" still matches egg (a false alarm, never a miss).
 *   "X free" isn't a negation before "range", "from" or "flowing" ("egg free range" is egg).
 * - Terms are regex-escaped, so user-supplied words cannot inject patterns (ReDoS-safe).
 */

const WORD = "[\\p{L}\\p{N}]";

export function normalize(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    // Curly and other apostrophes as a plain one ("5’-phosphate").
    .replace(/[’‘`´ʼ]/gu, "'")
    .toLowerCase()
    // E-numbers: "E 322", "E-322", "e322" → "e322" (loophole H5).
    .replace(/(?<![\p{L}\p{N}])e[\s-]?(\d{3,4}[a-z]?)(?![\p{L}\p{N}])/gu, "e$1")
    .replace(/\s+/g, " ")
    .trim();
}

function escape(term: string): string {
  return term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isWildcard(term: string): boolean {
  return term.startsWith("*") || term.endsWith("*");
}

function termPattern(term: string, plurals: boolean): RegExp {
  const before = term.startsWith("*");
  const after = term.length > 1 && term.endsWith("*");
  const body = escape(normalize(term.replace(/^\*|\*$/g, "")));
  const pre = before ? `${WORD}*` : "";
  // "strawberry" also matches "strawberries" (re-audit R12: a person's avoid word missed the plural).
  const yPlural = plurals && !after && /[^aeiou\W]y$/u.test(body);
  const stem = yPlural ? `${body.slice(0, -1)}(?:y|ies)` : body;
  const post = after ? `${WORD}*` : plurals && !yPlural ? "(?:s|es)?" : "";
  return new RegExp(`(?<!${WORD})${pre}${stem}${post}(?!${WORD})`, "u");
}

/**
 * Text that must be present for the term's pattern to match: its normalised body, without the
 * final "y" when the pattern also accepts "-ies". Used as a fast first test in findTerms.
 */
const needles = new Map<string, string>();
function needle(term: string): string {
  let n = needles.get(term);
  if (n === undefined) {
    const body = normalize(term.replace(/^\*|\*$/g, ""));
    n = /[^aeiou\W]y$/u.test(body) ? body.slice(0, -1) : body;
    if (needles.size > 5000) needles.clear();
    needles.set(term, n);
  }
  return n;
}

const cache = new Map<string, RegExp>();
function pattern(term: string, plurals: boolean): RegExp {
  const key = `${plurals ? 1 : 0}:${term}`;
  let re = cache.get(key);
  if (!re) {
    re = termPattern(term, plurals);
    if (cache.size > 5000) cache.clear();
    cache.set(key, re);
  }
  return re;
}

/**
 * An exclusion phrase as a pattern: its words may be joined by any mix of spaces and hyphens,
 * or none ("coconut milk", "coconut-milk", "coconutmilk", "riboflavin 5'-phosphate" for
 * "riboflavin 5' phosphate"), with an optional plural.
 */
const exclusionCache = new Map<string, RegExp>();
function exclusionPattern(phrase: string): RegExp {
  let re = exclusionCache.get(phrase);
  if (!re) {
    const words = normalize(phrase).split(/[\s-]+/).filter(Boolean).map(escape);
    re = new RegExp(`(?<!${WORD})${words.join("[\\s-]*")}(?:s|es)?(?!${WORD})`, "gu");
    if (exclusionCache.size > 5000) exclusionCache.clear();
    exclusionCache.set(phrase, re);
  }
  re.lastIndex = 0;
  return re;
}

const exclusionNeedles = new Map<string, string>();
function exclusionNeedle(phrase: string): string {
  let n = exclusionNeedles.get(phrase);
  if (n === undefined) {
    n = normalize(phrase).split(/[\s-]+/).filter(Boolean)[0] ?? "";
    if (exclusionNeedles.size > 5000) exclusionNeedles.clear();
    exclusionNeedles.set(phrase, n);
  }
  return n;
}

const NEGATED = new RegExp(
  `(?<!${WORD})(?:contains no|does not contain|free from|without|no added|no)\\s+${WORD}+` + `|${WORD}+[- ]free(?!${WORD})(?![- ](?:range|from|flow|flowing|running)(?!${WORD}))`,
  "gu",
);

/** Removes negated mentions ("peanut-free", "contains no milk"). Input must be normalised. */
function stripNegated(text: string): string {
  // Every negation form has one of these in it; most ingredient lists have none, and the
  // pattern is the slowest step of a match.
  if (!text.includes("free") && !text.includes("no ") && !text.includes("without") && !text.includes("not contain")) return text;
  return text.replace(NEGATED, " ");
}

/** The same ingredient text is matched against every word list: normalise it once. */
const normalized = new Map<string, string>();
function normalizeCached(text: string): string {
  let n = normalized.get(text);
  if (n === undefined) {
    n = normalize(text);
    if (normalized.size > 200) normalized.clear();
    normalized.set(text, n);
  }
  return n;
}

/**
 * Returns the terms found in `text`, in term order. Plain terms are returned as given;
 * wildcard terms return the word that matched ("wholewheat" for "*wheat").
 */
export function findTerms(text: string, terms: readonly string[], exclusions: readonly string[] = []): string[] {
  let t = ` ${normalizeCached(text)} `;
  // Longest first, so "gluten-free flour" goes before "gluten-free" (which would leave a bare
  // "flour"), whatever order the list is in. Plurals too: "tiger nuts" is excluded with "tiger nut".
  const ordered = [...exclusions].sort((a, b) => b.trim().length - a.trim().length);
  for (const ex of ordered) {
    if (ex.trim().length < 2) continue;
    // The phrase's first word has to be there for the phrase to be.
    if (!t.includes(exclusionNeedle(ex))) continue;
    t = t.replace(exclusionPattern(ex), " ");
  }
  t = stripNegated(t);
  const out: string[] = [];
  for (const term of terms) {
    const clean = term.trim();
    if (clean.replace(/\*/g, "").length < 2) continue;
    // Most terms aren't in the text at all: a plain substring test skips the regex for them.
    if (!t.includes(needle(clean))) continue;
    const m = pattern(clean, true).exec(t);
    if (!m) continue;
    const core = clean.replace(/^\*|\*$/g, "");
    const word = m[0].trim();
    // "shrimp*" matching "shrimps" is just the plain word: report it once, as the plain term.
    const hit = !isWildcard(clean) || [core, `${core}s`, `${core}es`].includes(word) ? core : word;
    if (!out.includes(hit)) out.push(hit);
  }
  return out;
}
