import { hasValue } from "./assess";
import { portionFor } from "./portion";
import { POSITIVE_RULES } from "./signals";
import { NEAR_SHARE, TRACKED_NAME, type DailyTarget, type Targets, type TrackedNutrient } from "./targets";
import type { Nutrients, Product } from "./types";

/**
 * "For you, today" (personal nutrition AI plan, 2026-12-23): how one portion of a product sits
 * in this person's day. The per-100 g rating (assess.ts) says what kind of product it is; this
 * says what the amount they are about to eat does to their daily limits, counting what they
 * have already logged today.
 *
 * Pure: the result page passes the label values, the limits (targets.ts) and today's totals in,
 * and shows the verdict, the sentence and the bars. Nothing here is written by a model.
 *
 * It compares with packaged foods the person LOGGED only, so "left for today" is an upper
 * bound: other meals add to it, and the page says so. Product information, not medical advice.
 */

// ---------------------------------------------------------------- portions

export interface PortionChoice {
  /** g (food) or ml (drink). */
  amount: number;
  /** On the button: "Half pack", "1 pack", "2 servings", "100 g". */
  label: string;
  /** Starts a sentence: "Half a pack", "One pack", "Two servings", "100 g". */
  phrase: string;
  /** "Two packs add" but "One pack adds". */
  plural: boolean;
}

export interface PortionChoices {
  choices: PortionChoice[];
  /** Index of the one selected first. */
  initial: number;
  /** What a portion is when it isn't obvious ("A serving is 30 g, from the label."). */
  note: string | null;
}

const maxWholePack = (kind: Product["kind"]): number => {
  const m = POSITIVE_RULES.packNoteMaxSize;
  return typeof m === "number" ? m : m[kind];
};

/**
 * A typical portion in g, for categories sold in packs nobody finishes in one go, used when the
 * label gives no serving size: 100 g of milk powder or cooking oil is not an amount anyone has.
 * Common label servings for these foods; NutriLens guidance, and like every threshold it needs
 * dietitian sign-off. Dry weight for rice, pasta, flour and custard.
 */
export const TYPICAL_PORTION: Readonly<Record<string, number>> = {
  "milk-powder": 25,
  "chocolate-drinks": 20,
  "breakfast-cereals": 30,
  custard: 30,
  biscuits: 30,
  snacks: 30,
  nuts: 30,
  confectionery: 25,
  cheese: 30,
  bread: 60,
  rice: 75,
  pasta: 75,
  flour: 75,
  "cooking-oil": 15,
  "tea-coffee": 2,
};

const WORDS = ["", "One", "Two", "Three"];
const trim = (v: number) => String(Math.round(v * 10) / 10);

/**
 * The amounts offered on a result. The label's serving when the pack holds two or more of them.
 * Otherwise a pack someone finishes in one go: half, one, two. A bigger pack: the label's serving
 * when it gives one, otherwise 50, 100 and 200 g or ml. Foods used a
 * little at a time (a stock cube, a spoon of spread): one, two or three portions.
 */
export function portionChoices(p: Pick<Product, "kind" | "packSize" | "servingSize" | "categoryId">): PortionChoices {
  const unit = p.kind === "drink" ? "ml" : "g";
  const times = (size: number, one: string, many: string): PortionChoice[] =>
    [1, 2, 3].map((n) => ({ amount: size * n, label: `${n} ${n === 1 ? one : many}`, phrase: `${WORDS[n]} ${n === 1 ? one : many}`, plural: n > 1 }));
  const small = portionFor(p);
  if (small) return { choices: times(small.size, "portion", "portions"), initial: 0, note: `A portion is ${small.label}.` };
  const pack = p.packSize;
  const serving = p.servingSize;
  const servings = (size: number): PortionChoices => ({ choices: times(size, "serving", "servings"), initial: 0, note: `A serving is ${trim(size)} ${unit}, from the label.` });
  // The label's own serving wins when the pack holds two or more of them: a 150 g box of crackers
  // with a 30 g serving isn't eaten whole (AI test, 2026-12-24). A 70 g pack of noodles whose
  // serving is the pack stays "1 pack".
  if (hasValue(serving) && serving > 0 && serving <= 500 && hasValue(pack) && pack >= serving * 2) return servings(serving);
  if (hasValue(pack) && pack > 0 && pack <= maxWholePack(p.kind))
    return {
      choices: [
        { amount: pack / 2, label: "Half pack", phrase: "Half a pack", plural: false },
        { amount: pack, label: "1 pack", phrase: "One pack", plural: false },
        { amount: pack * 2, label: "2 packs", phrase: "Two packs", plural: true },
      ],
      initial: 1,
      note: `A pack is ${trim(pack)} ${unit}.`,
    };
  if (hasValue(serving) && serving > 0 && serving <= 500) return servings(serving);
  const typical = TYPICAL_PORTION[p.categoryId];
  if (typical) return { choices: times(typical, "portion", "portions"), initial: 0, note: `No serving size on the label, so a portion is a typical ${typical} g.` };
  // Nothing to go on: plain amounts. A glass for a drink; for a food, 100 g is the label's own unit.
  const amounts = p.kind === "drink" ? [125, 250, 500] : [50, 100, 200];
  return {
    choices: amounts.map((a) => ({ amount: a, label: `${a} ${unit}`, phrase: `${a} ${unit}`, plural: false })),
    initial: 1,
    note: null,
  };
}

// ---------------------------------------------------------------- the day

export type DayVerdict = "good" | "tight" | "over";

export interface DayBar {
  nutrient: TrackedNutrient;
  /** "Salt", "Saturated fat", "Calories". */
  name: string;
  limit: number;
  /** Logged today before this portion. */
  eaten: number;
  /** This portion. */
  add: number;
  total: number;
  over: boolean;
  /** Bar widths, 0 to 100; together never more than 100. */
  eatenPct: number;
  addPct: number;
  /** "3.5 of 3.75 g". */
  value: string;
  /** "0.25 g left for the rest of today" or "2.15 g over your limit for today". */
  note: string;
}

export interface DayFit {
  verdict: DayVerdict;
  headline: string;
  /** The reason, in sentences: the limit, what is logged, what this portion does. */
  because: string;
  /** Every limit the label has a value for, the one this product uses most of first. */
  bars: DayBar[];
  /** The limit the verdict is about; null when the portion adds next to nothing to any. */
  driver: TrackedNutrient | null;
  /** Some entry logged today had no value for a nutrient shown: the real totals are higher. */
  lowerBound: boolean;
}

/** This portion must add at least this share of a limit before it is blamed for going over it. */
const COUNTS_FROM = 0.1;
/** One portion that takes this share of a day's limit by itself is never just "a good portion". */
const BIG_SHARE = 0.5;

const BAR_NAME: Record<TrackedNutrient, string> = { energy_kcal: "Calories", fat_g: "Fat", saturates_g: "Saturated fat", sugars_g: "Sugar", salt_g: "Salt" };
/** "your salt limit", "your calorie limit". */
const LIMIT_NAME: Record<TrackedNutrient, string> = { energy_kcal: "calorie", fat_g: "fat", saturates_g: "saturated fat", sugars_g: "sugar", salt_g: "salt" };

/** "3.75 g", "0.25 g", "12.5 g", "1,800 kcal": two decimals under 10 g, so 3.75 isn't shown as 3.8. */
export function dayAmount(n: TrackedNutrient, v: number): string {
  if (n === "energy_kcal") return `${Math.round(v).toLocaleString("en-NG")} kcal`;
  return `${Number(v.toFixed(v < 10 ? 2 : 1))} g`;
}

const num = (n: TrackedNutrient, v: number) => dayAmount(n, v).replace(/ (g|kcal)$/, "");

export interface DayFitOptions {
  /** Someone else's day ("Tobi"): sentences name them instead of saying "you". */
  who?: string;
  /** The per-100 g rating is a Poor match: a portion inside the limits isn't called "good". */
  poor?: boolean;
  /** Nutrients some entry logged today had no value for. */
  missing?: readonly TrackedNutrient[];
  /**
   * The result is a Caution (say, "may contain peanuts" for someone with a peanut allergy). The
   * limits are still worth showing, but nothing here may read as "fine" or "good": the card sat
   * under an allergy caution saying "Fine today" (AI test, 2026-12-24).
   */
  caution?: boolean;
}

/**
 * How `portion` of a product with these per-100 values sits in the day. Null when there are no
 * targets for this person (a baby or toddler) or the label has none of the values.
 */
export function dayFit(per100: Nutrients, portion: PortionChoice, targets: Targets, eatenToday: Partial<Record<TrackedNutrient, number>>, opts: DayFitOptions = {}): DayFit | null {
  if (!targets.applies) return null;
  const who = opts.who?.trim();
  const your = who ? `${who}'s` : "your";
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const rows: { target: DailyTarget; bar: DayBar; share: number; per: number }[] = [];
  for (const target of targets.list) {
    const n = target.nutrient;
    const v = per100[n];
    if (!hasValue(v) || target.amount <= 0) continue;
    const limit = target.amount;
    const eaten = Math.max(0, eatenToday[n] ?? 0);
    const add = (v * portion.amount) / 100;
    const total = eaten + add;
    const over = total > limit + 1e-9;
    const eatenPct = Math.min(100, (eaten / limit) * 100);
    rows.push({
      target,
      share: add / limit,
      per: v / limit,
      bar: {
        nutrient: n,
        name: BAR_NAME[n],
        limit,
        eaten,
        add,
        total,
        over,
        eatenPct,
        addPct: Math.max(0, Math.min(100 - eatenPct, (add / limit) * 100)),
        value: `${num(n, total)} of ${dayAmount(n, limit)}`,
        note: over ? `${dayAmount(n, total - limit)} over ${your} limit for today` : `${dayAmount(n, limit - total)} left for the rest of today`,
      },
    });
  }
  if (!rows.length) return null;
  // The same order for every portion: by how much of the limit 100 g uses.
  rows.sort((a, b) => b.per - a.per);
  const bars = rows.map((r) => r.bar);
  const counted = rows.filter((r) => r.share >= COUNTS_FROM);
  const worst = (list: typeof rows) => list.reduce<(typeof rows)[number] | null>((a, b) => (!a || b.bar.total / b.bar.limit > a.bar.total / a.bar.limit ? b : a), null);
  const overRow = worst(counted.filter((r) => r.bar.over));
  const tightRow = overRow ? null : worst(counted.filter((r) => r.bar.total >= r.bar.limit * NEAR_SHARE || r.share >= BIG_SHARE));
  const verdict: DayVerdict = overRow ? "over" : tightRow ? "tight" : "good";
  const [first] = rows;
  const lead = overRow ?? tightRow ?? (first && first.share > 0.02 ? first : null);
  const lowerBound = bars.some((b) => (opts.missing ?? []).includes(b.nutrient));

  if (!lead)
    return {
      verdict,
      headline: opts.caution ? "Inside the daily limits, but read the caution first" : opts.poor ? "Within the limits today" : "A good choice for today",
      because: `${portion.phrase} ${portion.plural ? "add" : "adds"} next to nothing to ${your} daily limits.`,
      bars,
      driver: null,
      lowerBound,
    };

  const n = lead.target.nutrient;
  const b = lead.bar;
  const name = TRACKED_NAME[n];
  const headline =
    verdict === "over"
      ? n === "energy_kcal"
        ? `Too many calories for ${who ?? "you"} today`
        : `Too much ${name} for ${who ?? "you"} today`
      : verdict === "tight"
        ? b.total >= b.limit * NEAR_SHARE
          ? opts.caution
            ? `It would also use up ${your} ${name} for today`
            : `Fine once today, but it uses up ${your} ${name}`
          : opts.caution
            ? `It would also take half of ${your} ${name} today`
            : `Fine today, but it takes half of ${your} ${name}`
        : opts.caution
          ? "Inside the daily limits, but read the caution first"
          : opts.poor
            ? "Within the limits today, in this amount"
            : "A good portion for today";
  const limitText = lead.target.personal && lead.target.basis
    ? `${cap(your)} ${LIMIT_NAME[n]} limit is ${dayAmount(n, b.limit)} a day, ${lead.target.basis}.`
    : `The general ${LIMIT_NAME[n]} limit is ${dayAmount(n, b.limit)} a day.`;
  const logged = b.eaten > 0 ? `${who ? `${who} has` : "You have"} logged ${dayAmount(n, b.eaten)} so far.` : "Nothing is logged yet today.";
  const adds = `${portion.phrase} ${portion.plural ? "add" : "adds"} ${dayAmount(n, b.add)}`;
  const takes = b.eaten > 0 ? `, which takes ${who ?? "you"} to ${dayAmount(n, b.total)}` : "";
  const end =
    verdict === "over"
      ? `${takes}: ${dayAmount(n, b.total - b.limit)} over ${your} limit.`
      : verdict === "tight"
        ? `${takes}: ${b.total >= b.limit * 0.9 ? "almost all" : b.total >= b.limit * NEAR_SHARE ? "most" : "more than half"} of today.`
        : ` and leaves ${who ?? "you"} ${dayAmount(n, b.limit - b.total)} for the rest of today.`;
  return { verdict, headline, because: `${limitText} ${logged} ${adds}${end}`, bars, driver: n, lowerBound };
}
