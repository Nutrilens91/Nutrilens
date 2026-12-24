import { normalize } from "@nutrilens/rules";

/** Other names people search by (fix list 2026-11-28: "groundnut" returned nothing). */
const SEARCH_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  groundnut: ["peanut"],
  groundnuts: ["peanut"],
  peanut: ["groundnut"],
  peanuts: ["groundnut"],
  maize: ["corn"],
  corn: ["maize"],
  minerals: ["soft drink"],
  "soft drink": ["minerals"],
  "fizzy drink": ["soft drink"],
  garri: ["gari"],
  gari: ["garri"],
  "tin tomato": ["tomato paste"],
  "tinned tomato": ["tomato paste"],
  // Everyday names that found nothing (Nigerian food recognition, 2026-12-24).
  yogurt: ["yoghurt"],
  yoghurt: ["yogurt"],
  coke: ["coca cola"],
  "tin milk": ["evaporated milk"],
  "tinned milk": ["evaporated milk"],
  "liquid milk": ["evaporated milk"],
  "pure water": ["table water"],
  "sachet water": ["table water"],
  poundo: ["pounded yam"],
  ogi: ["pap"],
  akamu: ["pap"],
  spag: ["spaghetti"],
};

const wordAt = (word: string) => new RegExp(`(^|\\s)${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|\\s)`);

/** The (normalised) search term, then the same search with each other name swapped in. */
export function searchTerms(term: string): string[] {
  const out = [term];
  for (const [word, alts] of Object.entries(SEARCH_SYNONYMS)) {
    const re = wordAt(word);
    if (!re.test(term)) continue;
    for (const alt of alts) out.push(term.replace(re, (_m, lead: string) => `${lead}${alt}`).trim());
  }
  return [...new Set(out)];
}

/**
 * Letters and digits only: "coca cola", "coca-cola" and "cocacola" are the same search (fix list
 * 2026-11-28). ASCII only, exactly as the query squashes the stored search text.
 */
export function squash(s: string): string {
  return normalize(s).replace(/[^a-z0-9]+/g, "");
}
