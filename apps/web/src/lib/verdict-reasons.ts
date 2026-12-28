import type { Evidence } from "@nutrilens/rules";

/** Always shown in the verdict, however many there are: what the person must avoid, and a check that couldn't run. */
const SAFETY: readonly Evidence["code"][] = ["allergen", "custom_avoid", "intolerance", "trace", "possible", "missing_blocking"];
/** Then what else counts against it. An ingredient first: the day's bars can't show that one. */
const AGAINST: readonly Evidence["code"][] = ["ingredient", "capped", "high"];
const FAVOUR: readonly Evidence["code"][] = ["positive", "clear"];
const MAX = 3;

/**
 * The reasons that go in the verdict card, and the rest for "Why this rating" (result page,
 * 2026-12-28). Every safety reason is shown; other reasons only fill up to three. With nothing
 * against the product, what counts in its favour is shown instead. "data" lines are about the
 * record, not the verdict, and are in neither list.
 */
export function verdictReasons(evidence: readonly Evidence[]): { shown: Evidence[]; hidden: Evidence[] } {
  const all = evidence.filter((e) => e.code !== "data");
  const pick = (codes: readonly Evidence["code"][]) => codes.flatMap((c) => all.filter((e) => e.code === c));
  const safety = pick(SAFETY);
  // The rules say when a reason counts more because of the person's own condition: those lead.
  const own = (x: Evidence) => /health profile/i.test(x.text);
  const list = pick(AGAINST);
  const against = [...list.filter(own), ...list.filter((x) => !own(x))];
  const lead = safety.length || against.length ? [...safety, ...against.slice(0, Math.max(0, MAX - safety.length))] : pick(FAVOUR).slice(0, MAX);
  return { shown: lead, hidden: all.filter((e) => !lead.includes(e)) };
}
