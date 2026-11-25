import type { Assessment } from "@nutrilens/rules";

/** How a result ranks for "which fits better": a usable verdict first, then the score. */
function rank(a: Assessment): number {
  if (a.status === "not_suitable") return 0;
  if (a.status === "insufficient" || a.status === "not_assessed") return -1;
  if (a.status === "caution") return 1;
  return 2;
}

export type Fit = { winner: "a" | "b" | null; why: string };

/**
 * Which of two products fits a person's profile better (fix plan P4-09: Compare never named
 * one, even for a signed-in person). A product that can't be judged (no data, under review)
 * never "wins"; one that isn't suitable always loses to one that is; otherwise the match
 * score decides, and a difference under 5 points is "about the same".
 */
export function betterFit(a: Assessment, b: Assessment, names: { a: string; b: string }): Fit {
  const [ra, rb] = [rank(a), rank(b)];
  if (ra < 0 || rb < 0)
    return { winner: null, why: `We can't say: ${ra < 0 ? names.a : names.b} doesn't have enough checked data for your profile.` };
  if (ra !== rb) {
    const w = ra > rb ? "a" : "b";
    const loser = w === "a" ? b : a;
    const why = loser.status === "not_suitable" ? "the other isn't suitable for you" : "the other needs caution for you";
    return { winner: w, why: `${w === "a" ? names.a : names.b} fits your profile better: ${why}.` };
  }
  if (ra === 0) return { winner: null, why: "Neither is suitable for you." };
  const d = (a.score ?? 0) - (b.score ?? 0);
  if (Math.abs(d) < 5) return { winner: null, why: "They fit your profile about the same. Compare the reasons below." };
  const w = d > 0 ? "a" : "b";
  return { winner: w, why: `${w === "a" ? names.a : names.b} fits your profile better (${Math.max(a.score ?? 0, b.score ?? 0)}% against ${Math.min(a.score ?? 0, b.score ?? 0)}%).` };
}
