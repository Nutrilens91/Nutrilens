import { findTerms } from "./lexicon";
import type { SensitivityId, SignalId } from "./types";

/**
 * The shared vocabulary (rules 2026.11.10): one list of food concepts that both sides are read
 * into. A product's label text says which concepts it contains; a person's own avoid words say
 * which concepts they avoid; the check compares concept with concept, so the same thing under
 * two names can't be missed ("groundnut" and "peanuts", "pork" and "lard").
 *
 * A concept has
 * - `names`: what a person may type for exactly this thing;
 * - words to look for on a label, either from a reviewed list in the rules (`list`: an allergen,
 *   an intolerance or an ingredient signal, so admin edits and stored versions apply) or its own
 *   built-in `terms` / `possible` / `exclusions`, with the same meaning as in lexicons.ts;
 * - optionally a `parent`. Levels are what make a single member checkable on its own:
 *
 *   avoiding a concept      → its words and every concept below it  ("meat" finds lard, tallow, chicken)
 *   a word of a concept above, that isn't one of its other members → a possible source, Caution
 *                             ("pork": gelatine, sausage; "cashew": mixed nuts; "wheat": flour)
 *   a concept beside it     → nothing ("pork" doesn't find beef, "cashew" doesn't find almonds)
 *
 * Exclusions apply down the tree: a concept is read with its own and every exclusion above it.
 *
 * REVIEW STATUS. The lists that come from the rules are the reviewed ones. The built-in lists
 * below (meat and its kinds, palm oil, the single grains and nuts) were written and checked
 * against the catalogue on 2026-11-23 (docs/recommendation-algorithm.md says how) and, like
 * every list here, still need the dietitian's sign-off; words marked (local) need a native
 * speaker. They are reached only through a person's own avoid words.
 *
 * Known limits, on purpose:
 * - "meat" is land animals and birds. Fish and seafood are their own concepts.
 * - Halal and kosher can't be read from an ingredient list (they depend on slaughter and
 *   certification), so there is no such concept. Avoiding pork is not the same as halal.
 * - Additives that are only sometimes animal- or palm-derived (E471, E920, vitamin A palmitate)
 *   aren't listed: they are in most fortified products and would put a Caution on nearly all.
 */
export type ConceptList = { kind: "sensitivity"; id: SensitivityId } | { kind: "signal"; id: SignalId };

export interface ConceptWords {
  terms: readonly string[];
  possible: readonly string[];
  exclusions: readonly string[];
}

export interface Concept extends Partial<ConceptWords> {
  id: string;
  /** Used in sentences: `checked as ${label}`, `sometimes ${label}`. */
  label: string;
  parent?: string;
  names: readonly string[];
  list?: ConceptList;
  /**
   * Words of this concept that only sum up its members ("contains gluten", "tree nuts"). For one
   * member they are a possible source only when the label names no other member: "gluten" on a
   * wheat noodle is the wheat, not a hint of barley.
   */
  summary?: readonly string[];
  /**
   * Other things a general word can be: when the same ingredient names one of them, the word
   * isn't a possible source of this concept ("vegetable oil (sunflower)" isn't a possible palm
   * oil). Members of a group get each other's words automatically; this is for concepts whose
   * alternatives aren't in the vocabulary.
   */
  otherwise?: readonly string[];
}

/** How to get a rules list's words (assess.ts passes the active rules). */
export type WordLists = (list: ConceptList) => ConceptWords | undefined;

const s = (id: SensitivityId, label: string, names: readonly string[]): Concept => ({ id, label, names, list: { kind: "sensitivity", id } });
const g = (id: SignalId, label: string, names: readonly string[]): Concept => ({ id, label, names, list: { kind: "signal", id } });
/** One nut or grain under its group: its words are a subset of the group's list (tested). */
const member = (id: string, parent: string, names: readonly string[], terms: readonly string[]): Concept => ({
  id, label: names[0] ?? id, parent, names, terms, possible: [], exclusions: [],
});

export const VOCABULARY: readonly Concept[] = [
  // ---- Lists from the rules (allergens and intolerances).
  s("fish", "fish", ["fish", "eja", "azu", "kifi"]), // eja, azu, kifi (local)
  s("crustaceans", "crustaceans", ["crustacean"]),
  s("molluscs", "molluscs", ["mollusc", "mollusk"]),
  s("peanut", "peanut", ["peanut", "groundnut", "arachis", "monkey nut", "gyada", "epa", "ahuekere"]), // gyada, epa, ahuekere (local)
  { ...s("tree_nuts", "tree nuts", ["tree nut"]), summary: ["tree nut"] },
  s("milk", "milk", ["milk", "dairy"]),
  s("egg", "egg", ["egg"]),
  { ...s("gluten", "gluten", ["gluten"]), summary: ["gluten"] },
  s("soy", "soy", ["soy", "soya", "soja", "soybean"]),
  s("sesame", "sesame", ["sesame", "benniseed", "beniseed", "sim sim"]),
  s("mustard", "mustard", ["mustard"]),
  s("celery", "celery", ["celery"]),
  s("lupin", "lupin", ["lupin", "lupine"]),
  s("sulphites", "sulphites", ["sulphite", "sulfite"]),
  s("maize", "maize (corn)", ["maize", "corn"]),
  s("phenylalanine", "phenylalanine (aspartame)", ["phenylalanine"]),
  s("lactose", "lactose", ["lactose"]),
  s("fructose", "fructose", ["fructose"]),
  s("msg", "MSG (glutamates)", ["msg", "monosodium glutamate", "glutamate"]),
  s("caffeine", "caffeine", ["caffeine"]),
  // ---- Lists from the rules (ingredient signals).
  g("added_sugar", "added sugar", ["sugar", "added sugar"]),
  g("alcohol", "alcohol", ["alcohol"]),
  g("sweetener", "non-sugar sweeteners", ["sweetener", "artificial sweetener"]),
  g("trans_fat", "trans fat", ["trans fat"]),

  // ---- Single grains, under gluten.
  member("wheat", "gluten", ["wheat"], [
    "wheat", "spelt", "kamut", "khorasan", "triticale", "einkorn", "emmer", "farro", "semolina", "durum", "couscous", "bulgur", "seitan",
    "wheat*", "*wheat", "semolina*",
  ]),
  member("barley", "gluten", ["barley"], ["barley", "malt", "malted barley", "barley*", "*barley"]),
  member("rye", "gluten", ["rye"], ["rye", "triticale"]),

  // ---- Single nuts, under tree nuts.
  member("almond", "tree_nuts", ["almond"], ["almond", "marzipan", "frangipane", "almond*"]),
  member("cashew", "tree_nuts", ["cashew", "cashew nut"], ["cashew", "cashew*"]),
  member("hazelnut", "tree_nuts", ["hazelnut", "filbert"], ["hazelnut", "filbert", "gianduja", "hazelnut*"]),
  member("walnut", "tree_nuts", ["walnut"], ["walnut", "walnut*"]),
  member("pecan", "tree_nuts", ["pecan", "pecan nut"], ["pecan", "pecan*"]),
  member("pistachio", "tree_nuts", ["pistachio"], ["pistachio", "pistachio*"]),
  member("macadamia", "tree_nuts", ["macadamia", "macadamia nut", "queensland nut"], ["macadamia", "queensland nut", "macadamia*"]),
  member("brazil_nut", "tree_nuts", ["brazil nut"], ["brazil nut"]),
  member("pine_nut", "tree_nuts", ["pine nut"], ["pine nut"]),

  // ---- Meat: land animals and birds. Its own words are the ones that don't say which animal,
  // so each is a possible source for every kind below.
  {
    id: "meat",
    label: "meat",
    names: ["meat", "animal meat"],
    terms: [
      "meat", "meat*", "meat extract", "meat stock", "animal fat", "animal shortening", "animal rennet",
      "gelatine", "gelatin", "e441",
      "sausage", "salami", "pepperoni", "chorizo", "mortadella", "frankfurter", "hot dog", "black pudding",
      "jerky", "offal", "tripe", "liver", "bone marrow", "bone broth", "dripping",
      "kilishi", // (local). Not "suya": on a label it is nearly always the spice mix.
    ],
    possible: ["stock", "broth", "bouillon", "rennet", "collagen"],
    exclusions: [
      // Not from land animals.
      "fish gelatine", "fish gelatin", "marine gelatine", "marine gelatin", "vegetable gelatine", "vegetable gelatin",
      "vegetarian gelatine", "vegetarian gelatin", "marine collagen", "fish collagen", "cod liver oil", "cod liver", "fish liver oil",
      "vegetable stock", "vegetable broth", "vegetable bouillon", "mushroom stock", "fish stock", "fish broth", "stock fish",
      "microbial rennet", "vegetarian rennet", "vegetable rennet", "non-animal rennet",
      // Meat in name only.
      "vegetarian sausage", "vegan sausage", "vegetable sausage", "soya sausage", "soy sausage",
      "soya meat", "soy meat", "meat substitute", "meat alternative", "meat analogue", "plant-based meat", "plant based meat",
      "coconut meat", "crab meat", "nut meat", "meat-free", "meat free",
    ],
  },
  {
    id: "pork",
    label: "pork",
    parent: "meat",
    names: ["pork", "pig", "pig meat", "pork meat", "swine"],
    terms: [
      "pork", "pork*", "pig", "swine", "porcine", "ham", "bacon", "bacon*", "lard", "gammon", "pancetta", "prosciutto",
      "pork gelatine", "pork gelatin", "porcine gelatine", "porcine gelatin",
      "elede", "alade", // (local)
    ],
    possible: [],
    exclusions: [
      "turkey ham", "chicken ham", "beef ham", "turkey bacon", "beef bacon", "chicken bacon", "vegetarian bacon", "vegan bacon",
      // Halal gelatine isn't from pigs. (Gelatine, stock or meat that names another animal is
      // left out for every kind: see prepare().)
      "halal gelatine", "halal gelatin",
    ],
  },
  {
    id: "beef",
    label: "beef",
    parent: "meat",
    names: ["beef", "cow meat", "bovine"],
    terms: [
      "beef", "beef*", "*beef", "bovine", "veal", "ox", "oxtail", "tallow", "suet", "bresaola",
      "beef gelatine", "beef gelatin", "bovine gelatine", "bovine gelatin",
      "cow meat", "cow skin", "cow leg", "cow foot", "cow tail",
      "ponmo", "kpomo", "shaki", // (local)
    ],
    possible: ["pastrami", "biltong"],
    exclusions: [
      "beef tomato", "beef tomatoes", "beefsteak tomato", "beefsteak tomatoes", "vegetable suet", "vegetarian suet",
    ],
  },
  {
    id: "poultry",
    label: "poultry",
    parent: "meat",
    names: ["poultry", "fowl"],
    terms: ["poultry", "fowl", "chicken", "chicken*", "turkey", "duck", "goose", "hen", "guinea fowl"],
    possible: [],
    // An egg isn't meat (it has its own list).
    exclusions: ["chicken egg", "hen egg", "hen's egg", "hens egg", "hens' egg", "duck egg", "goose egg", "turkey egg", "chicken of the woods"],
  },
  {
    id: "lamb",
    label: "lamb, mutton or goat",
    parent: "meat",
    names: ["lamb", "mutton", "goat", "goat meat", "sheep", "chevon"],
    terms: ["lamb", "mutton", "goat", "sheep", "chevon", "hogget"],
    possible: [],
    // Milk from these animals isn't meat (milk has its own list).
    exclusions: [
      "goat milk", "goat's milk", "goats milk", "goats' milk", "goat cheese", "goat's cheese", "goats cheese", "goats' cheese",
      "goat butter", "goat's butter", "goat whey", "sheep milk", "sheep's milk", "sheeps milk", "sheep cheese", "sheep's cheese",
      "lamb's lettuce", "lambs lettuce",
    ],
  },

  // ---- Palm oil, including palm kernel oil (the same fruit).
  {
    id: "palm_oil",
    label: "palm oil",
    names: ["palm oil", "palm fat", "palm olein", "palm kernel oil"],
    terms: [
      "palm oil", "red palm oil", "palm fruit oil", "palm olein", "palmolein", "palm stearin", "palm stearine", "palm fat",
      "palm kernel", "palm kernel oil", "palm kernel fat", "palm shortening", "palm fruit",
      // Labels name the oil in brackets: "Vegetable fat (palm)", "vegetable oil (canola, palm, soybean)".
      "palm",
      "banga", "epo pupa", "manja", // (local)
    ],
    // A label that doesn't name the oil: in Nigeria it is often palm.
    possible: ["vegetable oil", "vegetable fat", "vegetable shortening", "shortening", "margarine", "vegetable ghee", "vanaspati"],
    // Other things from palms.
    exclusions: [
      "palm sugar", "coconut palm sugar", "palm wine", "palm heart", "heart of palm", "hearts of palm", "date palm", "palm date",
      "palm nectar", "palm syrup", "palm jaggery", "palm vinegar", "palm tree",
      // "X free" removes one word, which would leave a bare "palm".
      "palm oil free", "palm fat free",
    ],
    otherwise: [
      "sunflower", "sunflower*", "soybean", "soya bean", "soy bean", "soya", "soy", "rapeseed", "canola", "olive", "coconut", "corn",
      "maize", "groundnut", "peanut", "cottonseed", "cotton seed", "sesame", "shea", "rice bran", "safflower", "linseed", "flaxseed",
    ],
  },
];

/** Everyday words for more than one concept at once. */
export const CONCEPT_GROUPS: Readonly<Record<string, readonly string[]>> = {
  shellfish: ["crustaceans", "molluscs"],
  seafood: ["fish", "crustaceans", "molluscs"],
  nut: ["peanut", "tree_nuts"],
};

const BY_ID = new Map(VOCABULARY.map((c) => [c.id, c]));
const CHILDREN = new Map<string, Concept[]>();
for (const c of VOCABULARY) if (c.parent) CHILDREN.set(c.parent, [...(CHILDREN.get(c.parent) ?? []), c]);

export function concept(id: string): Concept | undefined {
  return BY_ID.get(id);
}

/** The concepts above `c`, nearest first. */
function ancestors(c: Concept): Concept[] {
  const out: Concept[] = [];
  for (let p = c.parent ? BY_ID.get(c.parent) : undefined; p && !out.includes(p); p = p.parent ? BY_ID.get(p.parent) : undefined) out.push(p);
  return out;
}

/** `c` and every concept below it. */
function subtree(c: Concept): Concept[] {
  const out = [c];
  // Children are added while the list is walked, so every level is reached.
  for (const n of out) for (const k of CHILDREN.get(n.id) ?? []) if (!out.includes(k)) out.push(k);
  return out;
}

const NO_WORDS: ConceptWords = { terms: [], possible: [], exclusions: [] };

function wordsOf(c: Concept, lists: WordLists): ConceptWords {
  if (c.list) return lists(c.list) ?? NO_WORDS;
  return { terms: c.terms ?? [], possible: c.possible ?? [], exclusions: c.exclusions ?? [] };
}

/** Lower case, no accents, and no spaces or hyphens: "Ground-nut" and "ground nut" are "groundnut". */
function key(word: string): string {
  return word
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/** The same word, allowing a plural ("peanuts", "molluscs", "sulphites"). */
export function sameWord(typed: string, name: string): boolean {
  return same(typed, name) || same(name, typed);
}

function same(typed: string, name: string): boolean {
  const a = key(typed);
  const b = key(name);
  return a.length > 1 && (a === b || a === `${b}s` || a === `${b}es`);
}

/** The concepts a typed avoid word names; empty when it is only a word (matched as written). */
export function avoidConcepts(word: string): Concept[] {
  const out: Concept[] = [];
  for (const c of VOCABULARY) if (c.names.some((n) => same(word, n))) out.push(c);
  for (const [name, ids] of Object.entries(CONCEPT_GROUPS))
    if (same(word, name))
      for (const id of ids) {
        const c = BY_ID.get(id);
        if (c && !out.includes(c)) out.push(c);
      }
  return out;
}

/** True when the concept, or one above it, is a sensitivity the person already ticked. */
export function coveredBy(c: Concept, declared: readonly string[]): boolean {
  return [c, ...ancestors(c)].some((x) => x.list?.kind === "sensitivity" && declared.includes(x.list.id));
}

export interface ConceptCheck {
  /** Words found that ARE the concept (or something below it). */
  contains: string[];
  /** The "may contain" statement names it. Only looked at when `contains` is empty. */
  trace: boolean;
  /** Words found that are sometimes it. Only looked at when there is no trace either. */
  possible: string[];
}

const uniq = (xs: string[]) => [...new Set(xs)];

interface Node {
  terms: readonly string[];
  possible: readonly string[];
  exclusions: string[];
}

interface Prepared {
  /** The concept and everything below it. */
  nodes: Node[];
  /** Words of the concepts above that could be this one ("gelatine" for pork, "mixed nuts" for cashew). */
  general: string[];
  generalExclusions: string[];
  /**
   * Words that say a general word is something else when they are in the same ingredient: the
   * other members' words ("beef" for pork: "beef gelatine", "gelatine (beef)", "chicken stock")
   * and the concept's own `otherwise` ("sunflower" for palm oil).
   */
  alternatives: string[];
  /** Summary words of a concept above, with its other members (see Concept.summary). */
  summaries: { words: string[]; others: Node[] }[];
}

/** Prepared once per concept and set of word lists (the lists of one rules version). */
const prepared = new WeakMap<WordLists, Map<string, Prepared>>();

function prepare(c: Concept, lists: WordLists): Prepared {
  let byId = prepared.get(lists);
  if (!byId) prepared.set(lists, (byId = new Map()));
  const hit = byId.get(c.id);
  if (hit) return hit;

  const node = (n: Concept): Node => {
    const w = wordsOf(n, lists);
    return { terms: w.terms, possible: w.possible, exclusions: uniq([n, ...ancestors(n)].flatMap((x) => [...wordsOf(x, lists).exclusions])) };
  };
  const mine = subtree(c);
  const above = ancestors(c);
  const general: string[] = [];
  const generalExclusions = [...node(c).exclusions];
  const summaries: Prepared["summaries"] = [];
  const alternatives = [...(c.otherwise ?? [])];
  for (const a of above) {
    const w = wordsOf(a, lists);
    const members = subtree(a).filter((n) => n !== a);
    const memberTerms = new Set(members.flatMap((n) => wordsOf(n, lists).terms.map((t) => t.toLowerCase())));
    const summary = new Set((a.summary ?? []).map((t) => t.toLowerCase()));
    // A word of the concept above that isn't one of its members' own words: "mixed nuts" for
    // cashew and "gelatine" for pork, but not "almond" for cashew or "barley" for wheat.
    const words = [...w.terms.filter((t) => !memberTerms.has(t.toLowerCase())), ...w.possible];
    general.push(...words.filter((t) => !summary.has(t.toLowerCase())));
    const others = members.filter((n) => !mine.includes(n) && !above.includes(n));
    if (summary.size) summaries.push({ words: words.filter((t) => summary.has(t.toLowerCase())), others: others.map(node) });
    alternatives.push(...others.flatMap((n) => wordsOf(n, lists).terms));
  }
  const out: Prepared = { nodes: mine.map(node), general: uniq(general), generalExclusions: uniq(generalExclusions), alternatives: uniq(alternatives), summaries };
  byId.set(c.id, out);
  return out;
}

/**
 * Reads label text for one concept. `text` is the flattened ingredient text (matchText),
 * `mayContain` the precautionary statement, and `scopes` each ingredient with its own
 * sub-ingredients (matchNodes). The order is the same as for a ticked allergy: contains, then
 * traces, then possible sources.
 *
 * With `scopes`, a possible source is read ingredient by ingredient, and doesn't count where
 * the same ingredient says it is something else: "vegetable oil (sunflower)" for palm oil,
 * "beef gelatine" or "gelatine (beef)" for pork, "wheat flour" for barley. Without them every
 * possible word counts (the safe side).
 */
export function checkConcept(c: Concept, text: string, mayContain: string, lists: WordLists, scopes?: readonly string[]): ConceptCheck {
  const p = prepare(c, lists);
  const contains = uniq(p.nodes.flatMap((n) => findTerms(text, n.terms, n.exclusions)));
  if (contains.length) return { contains, trace: false, possible: [] };

  // Summary words count only when the label names no other member they could stand for.
  const general = [
    ...p.general,
    ...p.summaries.filter((x) => !x.others.some((n) => findTerms(text, n.terms, n.exclusions).length > 0)).flatMap((x) => x.words),
  ];
  const possibleIn = (t: string): string[] =>
    uniq([
      ...p.nodes.flatMap((n) => (n.possible.length ? findTerms(t, n.possible, [...n.exclusions, ...n.terms]) : [])),
      ...(general.length ? findTerms(t, general, p.generalExclusions) : []),
    ]);
  const trace =
    !!mayContain &&
    (p.nodes.some((n) => findTerms(mayContain, [...n.terms, ...n.possible], n.exclusions).length > 0) ||
      (general.length > 0 && findTerms(mayContain, general, p.generalExclusions).length > 0));
  if (trace) return { contains, trace, possible: [] };

  const flat = possibleIn(text);
  if (!flat.length || !scopes || !p.alternatives.length) return { contains, trace, possible: flat };
  // Found somewhere: now ingredient by ingredient, leaving out the ones that say what they are.
  const possible = uniq(scopes.flatMap((scope) => (findTerms(scope, p.alternatives).length ? [] : possibleIn(scope))));
  // Words outside every ingredient scope (the allergy statement) still count.
  const outside = flat.filter((w) => !scopes.some((scope) => findTerms(scope, [w]).length > 0));
  return { contains, trace, possible: uniq([...possible, ...outside]) };
}

/** The product side: every concept the label text contains, may contain, or possibly contains. */
export function conceptsIn(
  text: string,
  mayContain: string,
  lists: WordLists,
  scopes?: readonly string[],
): { contains: string[]; trace: string[]; possible: string[] } {
  const out = { contains: [] as string[], trace: [] as string[], possible: [] as string[] };
  for (const c of VOCABULARY) {
    const r = checkConcept(c, text, mayContain, lists, scopes);
    if (r.contains.length) out.contains.push(c.id);
    else if (r.trace) out.trace.push(c.id);
    else if (r.possible.length) out.possible.push(c.id);
  }
  return out;
}

/** For the profile form: what each typed word is checked as ("groundnut" → ["peanut"]). */
export function avoidWordMeanings(words: readonly string[]): { word: string; checkedAs: string[] }[] {
  return words.flatMap((word) => {
    const checkedAs = avoidConcepts(word).map((c) => c.label);
    return checkedAs.length ? [{ word: word.trim(), checkedAs }] : [];
  });
}
