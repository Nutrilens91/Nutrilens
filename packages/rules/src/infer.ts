import { matchText } from "./ingredients";
import { findTerms } from "./lexicon";
import { effectFor, SIGNAL_EFFECTS, SIGNAL_LEXICONS } from "./signals";
import type { ConditionId, Evidence, HealthNeeds, Product, RulesConfig, SignalId, SignalNeed } from "./types";
import { DEFAULT_RULES } from "./config";

/**
 * What a product's name and category say it contains (rules 2026.11.26, Retest 1 N2, P3-15).
 *
 * With no ingredient list, "Peanut Butter Creamy" was "Not enough data" for a peanut allergy,
 * sardines were "Not enough data" for a vegetarian, and energy drinks raised no caffeine reason.
 * And with a list that doesn't spell it out, "Kari Ayam (Curry Chicken) Noodles" passed for a
 * vegetarian. The name is evidence too: what it names is treated as likely present, with the
 * reason said ("Likely contains peanut: the name says …"), until a reviewer confirms the list.
 * A name never clears anything: finding nothing in it means nothing.
 */

/** Words a category adds to what the name says (an energy drink is caffeinated even if not named so). */
const CATEGORY_WORDS: Readonly<Record<string, string>> = {
  "energy-drinks": "caffeine",
  "canned-fish": "fish",
  alcohol: "alcohol",
  "malt-drinks": "malt",
};

/**
 * What a name says beyond the ingredient words (Retest 2 R3): a malt drink is made from malted
 * barley (purines, for gout); margarine and shortening are often partly hydrogenated (trans
 * fat, for cholesterol and heart disease); gummy and jelly sweets are usually set with gelatine
 * (halal, vegetarian, vegan).
 */
const NAME_TERMS: Partial<Record<SignalId, readonly string[]>> = {
  caffeine: ["cola", "energy drink", "energy drinks", "coffee", "espresso", "cappuccino"],
  yeast_extract: ["malt", "malta", "maltina", "stout", "lager"],
  trans_fat: ["margarine", "shortening", "vegetable ghee", "cooking fat"],
  gelatin: ["gummy", "gummies", "gummi", "jelly sweets", "jelly babies", "jelly beans", "gold bears", "goldbears", "wine gums", "marshmallow", "marshmallows", "fruit gums"],
};

/** Signals the name can reveal: diets, alcohol, caffeine. */
const NAME_SIGNALS: readonly SignalId[] = ["meat", "fish_seafood", "pork", "gelatin", "alcohol", "caffeine", "yeast_extract", "trans_fat"];

export interface Inferred {
  evidence: Evidence[];
  notSuitable: boolean;
  caution: boolean;
  penalty: number;
  hits: string[];
}

export function inferFromName(
  p: Pick<Product, "name" | "categoryId"> & { brand?: string },
  needs: HealthNeeds,
  rules: RulesConfig = DEFAULT_RULES,
  already: { hits: readonly string[]; flags: readonly SignalId[] } = { hits: [], flags: [] },
): Inferred {
  const out: Inferred = { evidence: [], notSuitable: false, caution: false, penalty: 0, hits: [] };
  // A cola brand's soft drink is a cola even when the name shown leaves the brand out (Retest 4
  // C4: "Coca-Cola Zero Sugar" by Coca-Cola is shown as "Zero Sugar" and raised no caffeine).
  const colaBrand = colaBrandOf(p);
  const extra = colaBrand ? "caffeine" : CATEGORY_WORDS[p.categoryId];
  const text = matchText([p.name, ...(extra ? [extra] : [])]);
  const filed: Record<string, string> = { caffeine: "energy drinks", fish: "canned fish", alcohol: "alcoholic drinks", malt: "malt drinks" };
  const said = (found: string) =>
    extra && found === extra && !matchText([p.name]).includes(found)
      ? colaBrand
        ? `it is a cola from ${colaBrand}`
        : `it is filed under ${filed[extra] ?? extra}`
      : `the name says “${p.name}”`;
  const seen = new Set(already.hits.map((h) => h.toLowerCase()));

  for (const id of needs.sensitivities) {
    const lex = rules.lexicons[id] ?? DEFAULT_RULES.lexicons[id];
    if (!lex) continue;
    const found = findTerms(text, lex.terms, lex.exclusions);
    const f = found[0];
    if (!f || found.some((t) => seen.has(t.toLowerCase()))) continue;
    // The ingredient list already showed it under another of its names ("groundnut" on the
    // list, "Peanut" in the name): one reason, the definite one, not two.
    if (already.hits.some((h) => findTerms(matchText([h]), lex.terms, lex.exclusions).length > 0)) continue;
    if (lex.kind === "allergy") out.notSuitable = true;
    else out.caution = true;
    out.evidence.push({
      code: lex.kind === "allergy" ? "allergen" : "intolerance",
      text: `Your health profile says you have ${lex.label}. This product likely contains ${f} (${said(f)}), so treat it as not suitable until the ingredient list is checked.`,
    });
    out.hits.push(f);
  }

  const lex = rules.signals ?? SIGNAL_LEXICONS;
  const table = rules.signalEffects ?? SIGNAL_EFFECTS;
  const scope: SignalNeed[] = ["general", ...(needs.conditions as readonly ConditionId[])];
  for (const id of NAME_SIGNALS) {
    if (already.flags.includes(id)) continue;
    // "Likely partly hydrogenated" and "likely malt" are for the conditions that list them, not
    // a general penalty on every margarine or malt drink.
    const e = effectFor(id, id === "trans_fat" || id === "yeast_extract" ? scope.filter((x) => x !== "general") : scope, table);
    const l = lex[id];
    if (!e || !l) continue;
    const terms = [...(id === "trans_fat" ? [] : l.terms), ...(NAME_TERMS[id] ?? [])];
    const found = findTerms(text, terms, l.exclusions);
    const f = found[0];
    if (!f || found.some((t) => seen.has(t.toLowerCase()))) continue;
    const what = id === "trans_fat" ? "partially hydrogenated fat (trans fat)" : id === "gelatin" ? "gelatine" : id === "yeast_extract" ? "malt (purines)" : f === "alcohol" || f === "caffeine" ? f : `${f} (${l.label})`;
    // Retest 3 S4: "the name says 'Gold Bears Juicy'" didn't explain itself.
    const line =
      id === "gelatin" && !matchText([p.name]).includes("gelatin")
        ? `Likely contains gelatine: gummy and jelly sweets such as “${p.name}” are usually made with it. ${e.why}`
        : `Likely contains ${what}: ${said(f)}. ${e.why}`;
    if (e.block) {
      out.notSuitable = true;
      out.evidence.push({ code: "ingredient", text: line });
    } else if (e.caution || e.penalty) {
      // From the name the amount is unknown: "check the pack" (Caution), with the penalty too
      // (Retest 2 R3: Malta Guinness was "Good match 87%" for gout).
      out.caution = true;
      out.penalty += e.penalty ?? 0;
      out.evidence.push({ code: "ingredient", text: line });
    } else if (e.note) {
      out.evidence.push({ code: "note", text: line });
    }
    out.hits.push(f);
  }
  return out;
}

const COLA_BRAND = /\b(coca[\s-]?cola|coke|pepsi(?:co)?)\b/i;
/** Their soft drinks that aren't colas, so have no caffeine. */
const NOT_COLA = /\b(fanta|sprite|schweppes|7\s?up|seven\s?up|mirinda|minute maid|five alive|limca|krest|tonic|bitter lemon|soda water|club soda|lemonade|ginger|orange|lemon|lime|pineapple|apple|grape|water|juice|teem|mountain dew|aquafina|eva)\b/i;

/** "Coca-Cola" or "Pepsi" when this is one of their colas (soft drinks only), else null. */
export function colaBrandOf(p: Pick<Product, "name" | "categoryId"> & { brand?: string }): string | null {
  if (p.categoryId !== "soft-drinks") return null;
  const m = COLA_BRAND.exec(`${p.brand ?? ""} ${p.name}`);
  if (!m?.[1] || NOT_COLA.test(p.name)) return null;
  return /pepsi/i.test(m[1]) ? "Pepsi" : "Coca-Cola";
}

/** "Beer 5% vol" → 5. */
export function abvFromName(name: string): number | null {
  const m = /(\d+(?:[.,]\d+)?)\s*%\s*(?:vol|abv|alc)/i.exec(name);
  return m?.[1] ? Number(m[1].replace(",", ".")) : null;
}

/** Conditions for which any alcoholic drink is Not suitable (Retest 1 N1), with why. */
export const ALCOHOL_NOT_SUITABLE: Readonly<Partial<Record<ConditionId, string>>> = {
  pregnancy: "No amount of alcohol is known to be safe in pregnancy.",
  breastfeeding: "Alcohol passes into breast milk.",
  halal: "Alcohol isn't halal.",
  infant: "Alcohol is never safe for babies and young children.",
  fatty_liver: "Liver guidelines advise avoiding alcohol with fatty liver.",
  gout: "Alcohol, especially beer, raises uric acid and triggers gout attacks.",
};
