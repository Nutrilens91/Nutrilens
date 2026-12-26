import { CONDITION_NAMES } from "./names";
import { DAILY } from "./signals";
import type { AboutYou, ActivityLevel, ConditionId, Goal, HealthNeeds, Sex } from "./types";

/**
 * Personal food tracking (owner feedback 2026-12-05): daily targets for the nutrients people
 * log, and what their log says about them over the last days. Pure: the web app passes the
 * entries in and shows the sentences.
 *
 * Targets are for adults (WHO Healthy diet fact sheet, 2020, and the EU/UK reference intakes
 * the pack labels use), lowered where the person's health profile calls for it. They compare
 * with packaged foods the person LOGGED only, so going over one from those alone is a real
 * signal; staying under it says nothing about the rest of their meals, and the page says so.
 *
 * Nothing here is a diagnosis or a prescription: it is product information, as on a result.
 */

export type TrackedNutrient = "energy_kcal" | "fat_g" | "saturates_g" | "sugars_g" | "salt_g";
export const TRACKED: readonly TrackedNutrient[] = ["salt_g", "sugars_g", "saturates_g", "fat_g", "energy_kcal"];

/** How a nutrient reads in a sentence ("of salt", "less saturated fat"). */
export const TRACKED_NAME: Record<TrackedNutrient, string> = {
  energy_kcal: "calories",
  fat_g: "fat",
  saturates_g: "saturated fat",
  sugars_g: "sugar",
  salt_g: "salt",
};

export interface DailyTarget {
  nutrient: TrackedNutrient;
  /** The most a day, in g (kcal for energy). */
  amount: number;
  /** True when the health profile changed it from the general target. */
  personal: boolean;
  /** Where it comes from, in a sentence ("WHO advises under 5 g of salt a day."). */
  why: string;
  /**
   * What made it personal, as the end of "Your salt limit is 3.75 g a day, …": "lowered for
   * high blood pressure", "worked out from age, size, activity and goal", "for a child of 6".
   */
  basis?: string;
}

export interface Targets {
  /** False when adult targets don't fit the profile (a baby or toddler): no targets, no warnings. */
  applies: boolean;
  /** Why there are none, when `applies` is false. */
  note?: string;
  list: DailyTarget[];
}

/** Salt: the American Heart Association's ideal of 1,500 mg sodium a day, as salt (× 2.5). */
const SALT_LOW = 3.75;
/** Free sugars: WHO's further reduction, under 5% of energy (about 25 g). */
const SUGAR_LOW = 25;
/** Saturated fat: about 6% of 2,000 kcal (American Heart Association, for high cholesterol). */
const SATURATES_LOW = 13;
/** Saturated fat: WHO, under 10% of energy (about 20 g on 2,000 kcal). */
const SATURATES = 20;
/** Fat: the EU/UK reference intake printed on packs. */
const FAT = 70;

const SALT_CONDITIONS: readonly ConditionId[] = ["hypertension", "heart", "kidney"];
const SUGAR_CONDITIONS: readonly ConditionId[] = ["diabetes", "diabetes_t1", "prediabetes", "weight", "fatty_liver"];
const SATURATES_CONDITIONS: readonly ConditionId[] = ["cholesterol", "heart"];
/** More energy is needed: no calorie target, so no calorie warnings. */
const MORE_ENERGY: readonly ConditionId[] = ["pregnancy", "breastfeeding"];

function namesOf(needs: HealthNeeds, from: readonly ConditionId[]): string | null {
  const hit = needs.conditions.filter((c) => from.includes(c)).map((c) => CONDITION_NAMES[c]);
  const [first] = hit;
  if (first === undefined) return null;
  return hit.length === 1 ? first : `${hit.slice(0, -1).join(", ")} and ${hit[hit.length - 1]}`;
}

const because = (names: string) => `Lower than the general target because your health profile includes ${names}.`;

// ---------------------------------------------------------------- calories from "About you"

/** Activity factors (physical activity level): mostly sitting, on your feet, very active. */
const ACTIVITY_FACTOR: Record<ActivityLevel, number> = { low: 1.4, moderate: 1.55, high: 1.75 };
/** kcal a day added or taken off for the goal. Losing weight: about half a kilo a week. */
const GOAL_KCAL: Record<Goal, number> = { lose: -500, maintain: 0, gain: 300, muscle: 250 };
/** A weight-loss target never goes below these (kcal a day): lower needs supervision. */
const KCAL_FLOOR: Record<Sex, number> = { female: 1200, male: 1500 };
/** Adult calorie estimates are for 18 and over. */
export const ADULT_AGE = 18;
/** Under this age NutriLens gives no daily targets at all. */
export const MIN_TARGET_AGE = 2;

/**
 * Calories a day for an adult from age, height, weight, activity and goal (Mifflin-St Jeor
 * resting energy × activity, then the goal), rounded to 50. Null when a number is missing or
 * the person is under 18. Sex not given: halfway between the two formulas.
 */
export function personalKcal(about: AboutYou | undefined): number | null {
  if (!about) return null;
  const { age, heightCm, weightKg } = about;
  if (typeof age !== "number" || typeof heightCm !== "number" || typeof weightKg !== "number" || age < ADULT_AGE) return null;
  const base = 10 * weightKg + 6.25 * heightCm - 5 * age;
  const resting = base + (about.sex === "male" ? 5 : about.sex === "female" ? -161 : -78);
  const total = resting * ACTIVITY_FACTOR[about.activity ?? "low"] + GOAL_KCAL[about.goal ?? "maintain"];
  const floor = about.sex === "male" ? KCAL_FLOOR.male : KCAL_FLOOR.female;
  return Math.max(floor, Math.round(total / 50) * 50);
}

/**
 * Children (2 to 17): limits by age band. Salt and free sugars: UK SACN (2003, 2015), capped at
 * the WHO adult limits. Energy: the middle of the UK estimated average requirements (SACN 2011)
 * for boys and girls. Needs dietitian sign-off before launch, like every threshold.
 * [up to age, salt g, free sugars g, kcal]
 */
const CHILD_BANDS: readonly (readonly [number, number, number, number])[] = [
  [3, 2, 14, 1100],
  [6, 3, 19, 1450],
  [10, 5, 24, 1800],
  [14, 5, 30, 2200],
  [17, 5, 30, 2500],
];

function childTargets(age: number, needs: HealthNeeds): Targets {
  const band = CHILD_BANDS.find((b) => age <= b[0]) ?? CHILD_BANDS[CHILD_BANDS.length - 1];
  if (!band) throw new Error("CHILD_BANDS is empty");
  const [, salt, sugar, kcal] = band;
  const child = `a child of ${age}`;
  const basis = `for ${child}`;
  const saturates = Math.round((kcal * 0.1) / 9);
  const list: DailyTarget[] = [
    { nutrient: "salt_g", amount: salt, personal: true, basis, why: `For ${child}, health guidance is no more than ${salt} g of salt a day.` },
    { nutrient: "sugars_g", amount: sugar, personal: true, basis, why: `For ${child}, health guidance is no more than ${sugar} g of free sugars a day.` },
    { nutrient: "saturates_g", amount: saturates, personal: true, basis, why: `About 10% of the energy ${child} needs: ${saturates} g of saturated fat a day.` },
    { nutrient: "fat_g", amount: Math.round((kcal * 0.35) / 9), personal: true, basis, why: `About 35% of the energy ${child} needs.` },
    { nutrient: "energy_kcal", amount: kcal, personal: true, basis, why: `An average for ${child}; an active child needs more.` },
  ];
  // A condition can only lower a child's limit, never raise it.
  const lower = (n: TrackedNutrient, to: number, from: readonly ConditionId[]) => {
    const names = namesOf(needs, from);
    const t = list.find((x) => x.nutrient === n);
    if (t && names && to < t.amount) Object.assign(t, { amount: to, basis: `lowered for ${names}`, why: because(names) });
  };
  lower("salt_g", SALT_LOW, SALT_CONDITIONS);
  lower("sugars_g", SUGAR_LOW, SUGAR_CONDITIONS);
  lower("saturates_g", SATURATES_LOW, SATURATES_CONDITIONS);
  return { applies: true, list };
}

/** The daily targets for this person. */
export function dailyTargets(needs: HealthNeeds): Targets {
  const age = needs.about?.age;
  if (needs.conditions.includes("infant") || (typeof age === "number" && age < MIN_TARGET_AGE))
    return {
      applies: false,
      note: "These targets are for adults, and your profile is set up for a baby or toddler, so NutriLens doesn't compare their log with targets. Ask a health worker what is right for their age.",
      list: [],
    };
  if (typeof age === "number" && age < ADULT_AGE) return childTargets(age, needs);
  const list: DailyTarget[] = [];
  const salt = namesOf(needs, SALT_CONDITIONS);
  list.push(
    salt
      ? { nutrient: "salt_g", amount: SALT_LOW, personal: true, basis: `lowered for ${salt}`, why: `${because(salt)} The American Heart Association's ideal is 1,500 mg of sodium a day (3.75 g of salt).` }
      : { nutrient: "salt_g", amount: DAILY.salt_g, personal: false, why: "WHO advises under 5 g of salt a day, from all foods." },
  );
  const sugar = namesOf(needs, SUGAR_CONDITIONS);
  list.push(
    sugar
      ? { nutrient: "sugars_g", amount: SUGAR_LOW, personal: true, basis: `lowered for ${sugar}`, why: `${because(sugar)} WHO suggests under 25 g of free sugars a day for extra benefit.` }
      : { nutrient: "sugars_g", amount: DAILY.sugars_g, personal: false, why: "WHO advises under 50 g of free sugars a day; less is better." },
  );
  const sat = namesOf(needs, SATURATES_CONDITIONS);
  list.push(
    sat
      ? { nutrient: "saturates_g", amount: SATURATES_LOW, personal: true, basis: `lowered for ${sat}`, why: `${because(sat)} The American Heart Association advises about 13 g of saturated fat a day.` }
      : { nutrient: "saturates_g", amount: SATURATES, personal: false, why: "WHO advises keeping saturated fat under 10% of your energy: about 20 g a day." },
  );
  list.push({ nutrient: "fat_g", amount: FAT, personal: false, why: "The reference intake on food labels is 70 g of fat a day for an average adult." });
  if (!needs.conditions.some((c) => MORE_ENERGY.includes(c))) {
    const own = personalKcal(needs.about);
    list.push(
      own
        ? { nutrient: "energy_kcal", amount: own, personal: true, basis: "worked out from age, size, activity and goal", why: "Worked out from your age, height, weight, activity and goal. An estimate: your own needs may differ." }
        : { nutrient: "energy_kcal", amount: DAILY.energy_kcal, personal: false, why: "2,000 kcal a day is the reference for an average adult; your own needs may differ." },
    );
  }
  return { applies: true, list };
}

// ---------------------------------------------------------------- analysis

/** One logged entry, as the analysis needs it. A null value is missing on the label. */
export interface TrackedEntry {
  eatenAt: Date;
  productId: string;
  productName: string;
  scanId: string | null;
  values: Partial<Record<TrackedNutrient, number | null>>;
}

export interface Contributor {
  productId: string;
  productName: string;
  /** The latest scan it was logged from, for a link to it (and its better options). */
  scanId: string | null;
  times: number;
  amount: number;
  /** Of the nutrient's total in the period, 0–1. */
  share: number;
}

export type TrackStatus = "over" | "near" | "ok" | "no_data";

export interface NutrientReport {
  target: DailyTarget;
  /** Total in the period; null when no entry had this value. */
  total: number | null;
  /** Some entry is missing this value: the real total is higher. */
  lowerBound: boolean;
  /** Days logged that had this value. */
  daysLogged: number;
  /** Each day logged that had this value, oldest first: what the week's chart draws. */
  daily: { day: string; amount: number }[];
  /** Days whose total went over the daily target. */
  overDays: { day: string; amount: number }[];
  /** The highest day. */
  peak: { day: string; amount: number } | null;
  status: TrackStatus;
  /** Biggest sources first. */
  contributors: Contributor[];
  /** Per day logged, against the period before (−0.2 = 20% less); null when it can't be compared. */
  change: number | null;
  /** The warning or note, in the words of the feedback ("You've had about…"). */
  message: string;
  /** What to do about it; null when within target. */
  tip: string | null;
}

export interface IntakeReport {
  days: number;
  /** The period's days (Nigerian calendar days), oldest first, ending today. */
  dayKeys: string[];
  /** Entries in the period. */
  count: number;
  daysLogged: number;
  /** Over first, then near, then the rest, in TRACKED order. */
  nutrients: NutrientReport[];
  /** Products logged at least twice in the period, most often first (up to 3). */
  frequent: { productId: string; productName: string; scanId: string | null; times: number }[];
  /** Patterns in plain words ("Your salt per day logged is down 25% on the week before."). */
  patterns: string[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
const FUTURE_SLACK_MS = 5 * 60 * 1000;
/** "Near" from this share of the daily target. */
export const NEAR_SHARE = 0.8;
/** A change smaller than this is "about the same" and isn't mentioned. */
const CHANGE_MIN = 0.15;
/** Both periods need this many days logged before they are compared. */
const COMPARE_MIN_DAYS = 2;
/** A product is named as the main source from this share of the total. */
const MAIN_SOURCE_SHARE = 0.3;

/** Nigeria is UTC+1 all year: a day is the UTC date of time + 1 h. */
export const watDay = (d: Date): string => new Date(d.getTime() + 60 * 60 * 1000).toISOString().slice(0, 10);

/** "Thu 3 Dec" for a day key. */
export function dayLabel(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()];
  const mo = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()];
  return `${wd} ${d.getUTCDate()} ${mo}`;
}

/** "5 g", "11.5 g", "120 g", "2,150 kcal": one decimal under 100 g. */
export function amountText(n: TrackedNutrient, v: number): string {
  if (n === "energy_kcal") return `${Math.round(v).toLocaleString("en-NG")} kcal`;
  return `${v >= 100 ? Math.round(v) : Math.round(v * 10) / 10} g`;
}

function targetText(t: DailyTarget): string {
  return t.nutrient === "energy_kcal" ? `${t.amount.toLocaleString("en-NG")} kcal` : `${t.amount} g`;
}

/** "of salt", or nothing for calories ("about 5,300 kcal"). */
const ofName = (n: TrackedNutrient) => (n === "energy_kcal" ? "" : ` of ${TRACKED_NAME[n]}`);

function inPeriod(entries: readonly TrackedEntry[], from: number, to: number): TrackedEntry[] {
  return entries.filter((e) => e.eatenAt.getTime() >= from && e.eatenAt.getTime() <= to);
}

function perDayLogged(entries: readonly TrackedEntry[], n: TrackedNutrient): { avg: number; days: number } | null {
  const days = new Map<string, number>();
  for (const e of entries) {
    const v = e.values[n];
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    days.set(watDay(e.eatenAt), (days.get(watDay(e.eatenAt)) ?? 0) + v);
  }
  if (!days.size) return null;
  return { avg: [...days.values()].reduce((a, b) => a + b, 0) / days.size, days: days.size };
}

function report(target: DailyTarget, window: readonly TrackedEntry[], before: readonly TrackedEntry[], days: number): NutrientReport {
  const n = target.nutrient;
  const name = TRACKED_NAME[n];
  const byDay = new Map<string, number>();
  const byProduct = new Map<string, Contributor & { last: number }>();
  let total = 0;
  let known = 0;
  let missing = 0;
  for (const e of window) {
    const v = e.values[n];
    if (typeof v !== "number" || !Number.isFinite(v)) {
      missing++;
      continue;
    }
    known++;
    total += v;
    const day = watDay(e.eatenAt);
    byDay.set(day, (byDay.get(day) ?? 0) + v);
    const c = byProduct.get(e.productId) ?? { productId: e.productId, productName: e.productName, scanId: e.scanId, times: 0, amount: 0, share: 0, last: 0 };
    c.times++;
    c.amount += v;
    if (e.eatenAt.getTime() >= c.last) {
      c.last = e.eatenAt.getTime();
      c.scanId = e.scanId ?? c.scanId;
      c.productName = e.productName;
    }
    byProduct.set(e.productId, c);
  }
  const lowerBound = missing > 0;
  const base = { target, lowerBound, contributors: [] as Contributor[], change: null as number | null };
  if (!known)
    return {
      ...base,
      total: null,
      daysLogged: 0,
      daily: [],
      overDays: [],
      peak: null,
      status: "no_data",
      message: window.length ? `No ${name} values on the labels of what you logged, so it can't be compared with your target.` : `Nothing logged in the past ${days} days.`,
      tip: null,
    };
  const dayList = [...byDay.entries()].map(([day, amount]) => ({ day, amount })).sort((a, b) => (a.day < b.day ? -1 : 1));
  const peak = dayList.reduce((a, b) => (b.amount > a.amount ? b : a));
  const overDays = dayList.filter((d) => d.amount > target.amount);
  const status: TrackStatus = overDays.length ? "over" : peak.amount >= target.amount * NEAR_SHARE ? "near" : "ok";
  const contributors = [...byProduct.values()]
    .map((c) => ({ productId: c.productId, productName: c.productName, scanId: c.scanId, times: c.times, amount: c.amount, share: total > 0 ? c.amount / total : 0 }))
    .sort((a, b) => b.amount - a.amount || a.productName.localeCompare(b.productName));

  const now = perDayLogged(window, n);
  const prev = perDayLogged(before, n);
  const change = now && prev && now.days >= COMPARE_MIN_DAYS && prev.days >= COMPARE_MIN_DAYS && prev.avg > 0 ? now.avg / prev.avg - 1 : null;

  const limit = targetText(target);
  const about = lowerBound ? "at least" : "about";
  let message: string;
  const [first] = overDays;
  if (status === "over" && first) {
    const when =
      overDays.length === 1
        ? `On ${dayLabel(first.day)} it was ${amountText(n, first.amount)}`
        : `On ${overDays.length} of the ${dayList.length} days you logged it went over, reaching ${amountText(n, peak.amount)} on ${dayLabel(peak.day)}`;
    message = `You've had ${about} ${amountText(n, total)}${ofName(n)} in the past ${days} days from the foods you logged. ${when}: above your daily target of ${limit}.`;
  } else if (status === "near")
    message = `Your ${name} came close to your daily target of ${limit} on ${dayLabel(peak.day)} (${amountText(n, peak.amount)}), from the foods you logged alone.`;
  else message = `Within your daily target of ${limit} on every day you logged (highest: ${amountText(n, peak.amount)}).`;
  const main = contributors[0];
  if (status !== "ok" && main && main.share >= MAIN_SOURCE_SHARE && contributors.length > 1)
    message += ` Most of it came from ${main.productName} (${main.times === 1 ? "once" : `${main.times} times`}, ${amountText(n, main.amount)}).`;
  else if (status !== "ok" && main && contributors.length === 1) message += ` All of it came from ${main.productName}.`;
  const tip =
    status === "over"
      ? n === "energy_kcal"
        ? "Consider smaller portions, or products with fewer calories."
        : `Consider choosing products with less ${name}.`
      : status === "near"
        ? `Keep an eye on ${name}: other meals add to it too.`
        : null;
  return { ...base, total, daysLogged: dayList.length, daily: dayList, overDays, peak, status, contributors, change, message, tip };
}

const RANK: Record<TrackStatus, number> = { over: 0, near: 1, ok: 2, no_data: 3 };

/** 00:00 Nigerian time on the day `d` falls in. */
const watDayStart = (d: Date): number => Date.parse(`${watDay(d)}T00:00:00+01:00`);

/**
 * What the log says over the last `days` days (default 7), against the person's targets.
 * The days are whole Nigerian calendar days, today and the ones before it: the week's chart
 * has one bar a day, and a rolling 7 × 24 hours would spill into an eighth.
 */
export function analyseIntake(entries: readonly TrackedEntry[], targets: Targets, opts: { days?: number; now?: Date } = {}): IntakeReport {
  const days = opts.days ?? 7;
  const now = (opts.now ?? new Date()).getTime();
  const from = watDayStart(new Date(now)) - (days - 1) * DAY_MS;
  const dayKeys = Array.from({ length: days }, (_, i) => watDay(new Date(from + i * DAY_MS)));
  const window = inPeriod(entries, from, now + FUTURE_SLACK_MS);
  const before = inPeriod(entries, from - days * DAY_MS, from - 1);
  const nutrients = targets.applies
    ? targets.list.map((t) => report(t, window, before, days)).sort((a, b) => RANK[a.status] - RANK[b.status] || TRACKED.indexOf(a.target.nutrient) - TRACKED.indexOf(b.target.nutrient))
    : [];

  const counts = new Map<string, { productId: string; productName: string; scanId: string | null; times: number; last: number }>();
  for (const e of window) {
    const c = counts.get(e.productId) ?? { productId: e.productId, productName: e.productName, scanId: e.scanId, times: 0, last: 0 };
    c.times++;
    if (e.eatenAt.getTime() >= c.last) {
      c.last = e.eatenAt.getTime();
      c.scanId = e.scanId ?? c.scanId;
    }
    counts.set(e.productId, c);
  }
  const frequent = [...counts.values()]
    .filter((c) => c.times >= 2)
    .sort((a, b) => b.times - a.times || a.productName.localeCompare(b.productName))
    .slice(0, 3)
    .map((c) => ({ productId: c.productId, productName: c.productName, scanId: c.scanId, times: c.times }));

  const patterns: string[] = [];
  for (const f of frequent) patterns.push(`You logged ${f.productName} ${f.times} times in the past ${days} days.`);
  for (const r of nutrients) {
    if (r.change === null || Math.abs(r.change) < CHANGE_MIN) continue;
    const pct = Math.round(Math.abs(r.change) * 100);
    const name = TRACKED_NAME[r.target.nutrient];
    patterns.push(
      r.change < 0
        ? `Your ${name} per day logged is down ${pct}% on the ${days} days before. Well done.`
        : `Your ${name} per day logged is up ${pct}% on the ${days} days before.`,
    );
  }
  return { days, dayKeys, count: window.length, daysLogged: new Set(window.map((e) => watDay(e.eatenAt))).size, nutrients, frequent, patterns };
}

/** Today's totals (Nigerian time) against the targets: for "today so far" right after logging. */
export function todaySoFar(entries: readonly TrackedEntry[], targets: Targets, now = new Date()): { target: DailyTarget; amount: number; lowerBound: boolean; status: TrackStatus }[] {
  if (!targets.applies) return [];
  const today = watDay(now);
  const mine = entries.filter((e) => watDay(e.eatenAt) === today);
  if (!mine.length) return [];
  return targets.list.map((t) => {
    let amount = 0;
    let lowerBound = false;
    for (const e of mine) {
      const v = e.values[t.nutrient];
      if (typeof v === "number" && Number.isFinite(v)) amount += v;
      else lowerBound = true;
    }
    const status: TrackStatus = amount > t.amount ? "over" : amount >= t.amount * NEAR_SHARE ? "near" : "ok";
    return { target: t, amount, lowerBound, status };
  });
}
