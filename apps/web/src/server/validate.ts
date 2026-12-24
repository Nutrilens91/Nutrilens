/** Input validation for auth and profile forms. Pure, unit-tested. */
import { ABOUT_LIMITS, ACTIVITY_LEVELS, CONDITIONS, GOALS, SENSITIVITIES, SEXES, type AboutYou, type ConditionId, type HealthNeeds, type SensitivityId } from "@nutrilens/rules";

export function normalizeEmail(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const e = input.trim().toLowerCase();
  if (e.length < 3 || e.length > 254) return null;
  // Deliberately simple: one @, a dot in the domain, no spaces or control characters.
  if (!/^[^\s@\p{Cc}]+@[^\s@\p{Cc}]+\.[^\s@\p{Cc}]{2,}$/u.test(e)) return null;
  return e;
}

/**
 * Nigerian mobile numbers only at launch (loophole W10: limits SMS abuse).
 * Accepts 0803…, 803…, 234803…, +234 803 … → +234803…
 */
export function normalizeNigerianPhone(input: unknown): string | null {
  if (typeof input !== "string") return null;
  let d = input.replace(/[\s\-().]/g, "");
  if (d.startsWith("+")) d = d.slice(1);
  if (!/^\d+$/.test(d)) return null;
  if (d.startsWith("234")) d = d.slice(3);
  else if (d.startsWith("0")) d = d.slice(1);
  if (!/^[789][01]\d{8}$/.test(d)) return null;
  return `+234${d}`;
}

// At least two characters: the matcher ignores one-letter words, so one would never be checked.
const CUSTOM_WORD = /^[\p{L}\p{M}][\p{L}\p{M}\s'-]{1,39}$/u;

/** A number from JSON or a form field ("42", 81.5); undefined when empty, null when not a number. */
function optionalNumber(v: unknown): number | null | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && /^\s*\d{1,3}(\.\d)?\s*$/.test(v)) return Number(v);
  return null;
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[]): T | null | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  return typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : null;
}

/**
 * "About you": age, sex, height, weight, goal and activity, each optional. Null when a value is
 * given but isn't one NutriLens accepts (out of range, an unknown option): nothing is guessed.
 * An empty field is simply left out, so `{}` is a valid answer.
 */
export function parseAbout(input: unknown): AboutYou | null {
  if (input === undefined || input === null) return {};
  if (typeof input !== "object" || Array.isArray(input)) return null;
  const o = input as Record<string, unknown>;
  const out: AboutYou = {};
  for (const k of ["age", "heightCm", "weightKg"] as const) {
    const n = optionalNumber(o[k]);
    if (n === null) return null;
    if (n === undefined) continue;
    const [lo, hi] = ABOUT_LIMITS[k];
    if (n < lo || n > hi || (k === "age" && !Number.isInteger(n))) return null;
    out[k] = n;
  }
  const sex = oneOf(o.sex, SEXES);
  const goal = oneOf(o.goal, GOALS);
  const activity = oneOf(o.activity, ACTIVITY_LEVELS);
  if (sex === null || goal === null || activity === null) return null;
  if (sex) out.sex = sex;
  if (goal) out.goal = goal;
  if (activity) out.activity = activity;
  return out;
}

/** Someone the account holder shops for ("Tobi"): a first name or nickname, nothing more. */
export function parsePersonName(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const t = input.trim().replace(/\s+/g, " ");
  return /^[\p{L}\p{M}][\p{L}\p{M}\s'-]{0,29}$/u.test(t) ? t : null;
}

/** Validates a health-needs payload against the allowed ids. Unknown values are rejected, not dropped. */
export function parseNeeds(input: unknown): HealthNeeds | null {
  if (!input || typeof input !== "object") return null;
  const o = input as Record<string, unknown>;
  const conditions = o.conditions;
  const sensitivities = o.sensitivities;
  const custom = o.customAvoid ?? [];
  if (!Array.isArray(conditions) || !Array.isArray(sensitivities) || !Array.isArray(custom)) return null;
  if (!conditions.every((c) => (CONDITIONS as readonly string[]).includes(c))) return null;
  if (!sensitivities.every((s) => (SENSITIVITIES as readonly string[]).includes(s))) return null;
  if (custom.length > 20) return null;
  const words: string[] = [];
  for (const w of custom) {
    if (typeof w !== "string") return null;
    const t = w.trim().replace(/\s+/g, " ");
    if (!t) continue;
    if (!CUSTOM_WORD.test(t)) return null;
    if (!words.some((x) => x.toLowerCase() === t.toLowerCase())) words.push(t);
  }
  const about = parseAbout(o.about);
  if (!about) return null;
  return {
    conditions: [...new Set(conditions as ConditionId[])],
    sensitivities: [...new Set(sensitivities as SensitivityId[])],
    customAvoid: words,
    // Left out when nothing was given, so a profile without it reads back exactly as before.
    ...(Object.keys(about).length ? { about } : {}),
  };
}

/**
 * Type 1 diabetes, type 2 diabetes (or not sure) and prediabetes describe one person's blood
 * sugar in three different ways, so a profile holds at most one of them (UX audit 2026-11-28).
 * The editor shows them as radios; the server refuses a save with more than one.
 */
export const DIABETES_CONDITIONS = ["diabetes", "diabetes_t1", "prediabetes"] as const satisfies readonly ConditionId[];

export function diabetesConflict(conditions: readonly string[]): boolean {
  return new Set(conditions.filter((c) => (DIABETES_CONDITIONS as readonly string[]).includes(c))).size > 1;
}

/**
 * parseNeeds for SAVING: also refuses more than one diabetes option. Kept apart from parseNeeds
 * so a profile stored before this rule still reads back as it was (readStoredNeeds), instead of
 * being treated as unreadable.
 */
export function parseNeedsForSave(input: unknown): HealthNeeds | "invalid" | "conflict" {
  const needs = parseNeeds(input);
  if (!needs) return "invalid";
  return diabetesConflict(needs.conditions) ? "conflict" : needs;
}

/**
 * The health-needs editor's own fields, as an HTML form sends them without JavaScript
 * (onboarding's Finish): "condition", "diabetes" (one radio; "" = none of these), "allergy",
 * "intolerance", "other" and "customAvoid" (comma-separated). Returns the raw shape for
 * parseNeeds/parseNeedsForSave to check; unknown ids are refused there, not here.
 */
export function needsFromFormEntries(entries: Iterable<[string, unknown]>): { conditions: string[]; sensitivities: string[]; customAvoid: string[] } {
  const conditions: string[] = [];
  const sensitivities: string[] = [];
  const customAvoid: string[] = [];
  for (const [k, v] of entries) {
    if (typeof v !== "string") continue;
    const value = v.slice(0, 400);
    if (k === "condition" || (k === "diabetes" && value !== "")) conditions.push(value);
    else if (k === "allergy" || k === "intolerance" || k === "other") sensitivities.push(value);
    else if (k === "customAvoid") customAvoid.push(...value.split(",").map((w) => w.trim()).filter(Boolean));
  }
  return { conditions, sensitivities, customAvoid };
}

/**
 * Marks a stored profile (or part of one) that this code can't read. The rules engine has no word
 * list for it, so every result says the allergy checks couldn't run instead of "no conflicts".
 */
export const UNREADABLE_NEED = "unreadable_profile" as SensitivityId;
export const UNREADABLE_NEEDS: HealthNeeds = Object.freeze({ conditions: [], sensitivities: [UNREADABLE_NEED], customAvoid: [] });

/**
 * Reads a profile back from storage. Unlike parseNeeds (strict, for saving), it never turns a
 * profile it can't fully read into "no needs": that showed a general score to someone with an
 * allergy (re-audit H1). Ids this code doesn't know (saved by newer code, before a rollback) are
 * kept, and the engine reports them as unchecked.
 */
export function readStoredNeeds(input: unknown): HealthNeeds {
  const strict = parseNeeds(input);
  if (strict) return strict;
  if (!input || typeof input !== "object") return UNREADABLE_NEEDS;
  const o = input as Record<string, unknown>;
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && /^[a-z_]{2,40}$/.test(x)) : []);
  const words = (Array.isArray(o.customAvoid) ? o.customAvoid : [])
    .filter((w): w is string => typeof w === "string" && CUSTOM_WORD.test(w.trim()))
    .map((w) => w.trim());
  // Only the limits use it: an unreadable "about" is dropped, which gives the general limits.
  const about = parseAbout(o.about);
  return {
    conditions: [...new Set(ids(o.conditions))].filter((c): c is ConditionId => (CONDITIONS as readonly string[]).includes(c)),
    // Always marked: something in it failed the strict check.
    sensitivities: [...new Set([...ids(o.sensitivities), UNREADABLE_NEED])] as SensitivityId[],
    customAvoid: words.slice(0, 20),
    ...(about && Object.keys(about).length ? { about } : {}),
  };
}

/** Guest history from the browser: a short list of product ids (existence is checked later). */
export function parseGuestHistory(input: unknown, knownIds?: ReadonlySet<string>): string[] {
  if (!Array.isArray(input)) return [];
  const out: string[] = [];
  for (const x of input.slice(0, 50)) {
    const id = typeof x === "object" && x !== null ? (x as { id?: unknown }).id : x;
    if (typeof id !== "string" || !/^[a-zA-Z0-9-]{2,80}$/.test(id)) continue;
    if (knownIds && !knownIds.has(id)) continue;
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * Only allow redirects to our own paths (no open redirects): a relative path that starts with a
 * single "/", with no "//" in the path, no backslash, no control character, and not too long.
 * A scheme ("https:", "javascript:") can't appear before the leading "/", so it is refused too.
 */
export function safeNext(input: unknown, fallback = "/home"): string {
  if (typeof input !== "string" || input.length > 1024) return fallback;
  if (!input.startsWith("/") || input.startsWith("//") || input.startsWith("/\\")) return fallback;
  // Browsers drop tabs and newlines from URLs ("/<tab>/evil" becomes "//evil"), so refuse every
  // control character, and backslashes, which some browsers treat as "/".
  if (/[\u0000-\u001f\u007f\\]/.test(input)) return fallback;
  // "//" anywhere in the path part (before "?" or "#"): never a path we link to.
  if (input.split(/[?#]/, 1)[0]!.includes("//")) return fallback;
  return input;
}

/**
 * A page that sends you on afterwards (sign-in, two-step verification) with the place you were
 * going kept in `?next=` (admin audit 2026-11-28, item 7). An unsafe or empty `next` is dropped,
 * and so is the page's own default destination (`/home` after sign-in, `/admin` after the
 * two-step check), to keep the URL short.
 */
export function withNext(page: string, next: unknown, extra: Record<string, string> = {}, defaultNext = "/home"): string {
  const to = safeNext(next, "");
  const q = new URLSearchParams({ ...extra, ...(to && to !== defaultNext ? { next: to } : {}) }).toString();
  return q ? `${page}?${q}` : page;
}
