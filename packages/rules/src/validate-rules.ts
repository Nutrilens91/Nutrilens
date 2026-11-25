import { POSITIVE_RULES, SIGNAL_EFFECTS, SIGNAL_LEXICONS } from "./signals";
import type { Lexicon, NutrientKey, ProductKind, RulesConfig, SensitivityId, SignalId, SignalLexicon, Weights } from "./types";
import { ANY_RED_CAP, CONDITIONS, NUTRIENTS, SENSITIVITIES, SIGNALS } from "./types";

/**
 * Strict validation for a rules version coming from the admin editor or the database (A4).
 * A bad rules version could hide an allergen from everyone, so anything unexpected is refused.
 */
export type RulesResult = { ok: true; rules: RulesConfig } | { ok: false; errors: string[] };

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** A word or phrase; a leading or trailing "*" matches joined spellings ("wheat*" → "wheatflour"). */
const TERM = /^\*?[\p{L}\p{N}][\p{L}\p{N}\s'().,&-]{0,59}\*?$/u;

function terms(v: unknown, where: string, errors: string[], min = 0): string[] {
  if (!Array.isArray(v)) {
    errors.push(`${where}: must be a list.`);
    return [];
  }
  const out: string[] = [];
  for (const t of v) {
    if (typeof t !== "string" || !TERM.test(t.trim())) {
      errors.push(`${where}: "${String(t).slice(0, 40)}" isn't a valid word or phrase.`);
      continue;
    }
    const clean = t.trim().replace(/\s+/g, " ");
    if (!out.some((x) => x.toLowerCase() === clean.toLowerCase())) out.push(clean);
  }
  if (out.length < min) errors.push(`${where}: needs at least ${min} entr${min === 1 ? "y" : "ies"}.`);
  if (out.length > 300) errors.push(`${where}: at most 300 entries.`);
  return out;
}

export function validateRulesConfig(input: unknown, previous: RulesConfig): RulesResult {
  const errors: string[] = [];
  if (!input || typeof input !== "object") return { ok: false, errors: ["Rules must be an object."] };
  const o = input as Record<string, unknown>;
  const version = typeof o.version === "string" ? o.version : "";
  if (!/^\d{4}\.\d{1,2}\.\d{1,3}$/.test(version)) errors.push("Version must look like 2026.11.3.");

  const thresholds = {} as RulesConfig["thresholds"];
  const th = (o.thresholds ?? {}) as Record<string, Record<string, unknown>>;
  for (const kind of ["food", "drink"] as ProductKind[]) {
    thresholds[kind] = {} as Record<NutrientKey, readonly [number, number]>;
    for (const n of NUTRIENTS) {
      const pair = th[kind]?.[n];
      if (!Array.isArray(pair) || pair.length !== 2 || !isNum(pair[0]) || !isNum(pair[1]) || pair[0] <= 0 || pair[1] <= pair[0]) {
        errors.push(`Thresholds ${kind} ${n}: need low > 0 and high > low.`);
        thresholds[kind][n] = previous.thresholds[kind][n];
      } else thresholds[kind][n] = [pair[0], pair[1]];
    }
  }

  const weights = (v: unknown, where: string): Weights => {
    const w: Weights = {};
    const src = (v ?? {}) as Record<string, unknown>;
    for (const k of Object.keys(src)) {
      if (!(NUTRIENTS as readonly string[]).includes(k)) errors.push(`${where}: unknown nutrient "${k}".`);
      else if (!isNum(src[k]) || (src[k] as number) < 0 || (src[k] as number) > 5) errors.push(`${where} ${k}: weight must be 0–5.`);
      else if ((src[k] as number) > 0) w[k as NutrientKey] = src[k] as number;
    }
    if (!Object.keys(w).length) errors.push(`${where}: at least one weight.`);
    return w;
  };
  const cw = (o.conditionWeights ?? {}) as Record<string, unknown>;
  const conditionWeights = {} as RulesConfig["conditionWeights"];
  for (const c of CONDITIONS) conditionWeights[c] = weights(cw[c], `Weights for ${c}`);
  const generalWeights = weights(o.generalWeights, "General weights");

  const num = (k: string, lo: number, hi: number): number => {
    const v = o[k];
    if (!isNum(v) || v < lo || v > hi) {
      errors.push(`${k} must be between ${lo} and ${hi}.`);
      return previous[k as keyof RulesConfig] as number;
    }
    return v;
  };
  const redCap = num("redCap", 0, 100);
  // Optional (rules 2026.11.6): older versions use the previous value, then the built-in one.
  let anyRedCap = previous.anyRedCap ?? ANY_RED_CAP;
  if (o.anyRedCap !== undefined) {
    if (!isNum(o.anyRedCap) || o.anyRedCap < redCap || o.anyRedCap > 100) errors.push("anyRedCap must be between redCap and 100.");
    else anyRedCap = o.anyRedCap;
  }
  const missingWeightLimit = num("missingWeightLimit", 1, 10);
  const alternativeMargin = num("alternativeMargin", 0, 50);
  const alternativeMinCompleteness = num("alternativeMinCompleteness", 3, 6);

  const lx = (o.lexicons ?? {}) as Record<string, Record<string, unknown>>;
  for (const k of Object.keys(lx)) if (!(SENSITIVITIES as readonly string[]).includes(k)) errors.push(`Unknown lexicon "${k}".`);
  const lexicons = {} as Record<SensitivityId, Lexicon>;
  for (const id of SENSITIVITIES) {
    const src = lx[id];
    const prev = previous.lexicons[id];
    if (!src) {
      errors.push(`Lexicon "${id}" is missing (allergens can't be removed).`);
      lexicons[id] = prev;
      continue;
    }
    lexicons[id] = {
      label: prev.label,
      noun: prev.noun,
      kind: prev.kind,
      terms: terms(src.terms, `${id} terms`, errors, 1),
      possible: terms(src.possible ?? [], `${id} possible`, errors),
      exclusions: terms(src.exclusions ?? [], `${id} exclusions`, errors),
    };
    // Guard against an exclusion silently cancelling a core term (e.g. excluding "milk").
    for (const ex of lexicons[id].exclusions) {
      if (lexicons[id].terms.some((t) => t.toLowerCase() === ex.toLowerCase())) errors.push(`${id}: "${ex}" is both a term and an exclusion.`);
    }
  }

  // Ingredient signal word lists (2026.11.5). Missing ones fall back to the previous version's,
  // then the built-in ones. Effects and positive-nutrient levels aren't editable here yet: they
  // carry over from the previous version (built-in values if it has none).
  const sx = (o.signals ?? {}) as Record<string, Record<string, unknown>>;
  for (const k of Object.keys(sx)) if (!(SIGNALS as readonly string[]).includes(k)) errors.push(`Unknown ingredient signal "${k}".`);
  const prevSignals = previous.signals ?? SIGNAL_LEXICONS;
  const signals = {} as Record<SignalId, SignalLexicon>;
  for (const id of SIGNALS) {
    const src = sx[id];
    const prev = prevSignals[id] ?? SIGNAL_LEXICONS[id];
    signals[id] = src
      ? {
          label: prev.label,
          terms: terms(src.terms, `signal ${id} terms`, errors, 1),
          possible: terms(src.possible ?? [], `signal ${id} possible`, errors),
          exclusions: terms(src.exclusions ?? [], `signal ${id} exclusions`, errors),
        }
      : prev;
  }

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    rules: {
      version,
      thresholds,
      nonFsaNutrients: previous.nonFsaNutrients,
      conditionWeights,
      generalWeights,
      redCap,
      anyRedCap,
      missingWeightLimit,
      alternativeMargin,
      alternativeMinCompleteness,
      lexicons,
      signals,
      signalEffects: previous.signalEffects ?? SIGNAL_EFFECTS,
      positives: previous.positives ?? POSITIVE_RULES,
    },
  };
}

/** Next version string: same month bumps the counter, a new month starts at .1. */
export function nextRulesVersion(current: string, now = new Date()): string {
  const ym = `${now.getUTCFullYear()}.${now.getUTCMonth() + 1}`;
  const m = /^(\d{4}\.\d{1,2})\.(\d+)$/.exec(current);
  return m && m[1] === ym ? `${ym}.${Number(m[2]) + 1}` : `${ym}.1`;
}
