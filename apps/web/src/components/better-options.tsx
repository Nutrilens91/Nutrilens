import Link from "next/link";
import { wantsBetterOption, type NoOptionsReason } from "@nutrilens/rules";
import type { ResultSnapshot } from "@/lib/catalogue-types";
import { Pill } from "./product-panels";
import s from "./ui.module.css";

type Option = ResultSnapshot["alternatives"][number];

/**
 * Why nothing is offered, said plainly ({c} is the category, lower case). Results stored
 * before this was recorded get the general line.
 */
const NO_OPTIONS: Record<NoOptionsReason | "unknown", string> = {
  no_category: "This product isn't in a category yet, so we can't compare it with similar products.",
  no_candidates: "This is the only product of its kind we have in {c} so far.",
  not_assessed: "NutriLens doesn't rate this kind of product, so it doesn't suggest others.",
  no_usable_data:
    "The other {c} in NutriLens are community data without a full ingredient list and nutrition panel yet, so we can't check them for you or suggest one.",
  none_pass_checks:
    "None of the other {c} we could check pass every check for your profile. Most are community data that NutriLens hasn't checked against the pack yet.",
  none_good_enough: "None of the products we could check in {c} is at least a Moderate match for you, so there isn't one we'd suggest instead.",
  none_better: "We don't have a product in {c} that is clearly better for you than this one.",
  unverified_only: "We don't have a better match in {c} yet.",
  unknown: "We don't have a better match in {c} yet.",
};

/**
 * Healthier options for a product that isn't a good fit (F8): verified alternatives first,
 * then products NutriLens hasn't checked yet (clearly labelled), then what to look for on
 * a label and tips for each of the person's needs. Ranked by match score only, never by
 * commission (C1).
 */
/**
 * `show`: "options" for the alternatives (high on the page), "tips" for what to look for and the
 * shopping tips, which go below the nutrition table so it stays near the top on a phone
 * (Retest 1 N10). Without it, both.
 */
export function BetterOptions({ snap, show }: { snap: ResultSnapshot; show?: "options" | "tips" }) {
  const { product: p, assessment: a } = snap;
  if (!wantsBetterOption(a)) return null;
  const options = show !== "tips";
  const tips = show !== "options";
  const verified = snap.alternatives;
  const unverified = snap.unverifiedOptions ?? [];
  const lookFor = snap.lookFor ?? [];
  const advice = snap.advice ?? [];
  const none = verified.length === 0 && unverified.length === 0;
  const categorised = p.categoryId !== "uncategorised";
  const browseHref = categorised ? `/search?category=${encodeURIComponent(p.categoryId)}` : "/search";
  const noOptions = snap.noOptions ?? (categorised ? "unknown" : "no_category");
  // "Healthier" compares two scores. A Not suitable or Not enough data product has none, so
  // the options are named for what they actually are (audit H3).
  const heading =
    a.status === "not_suitable" || a.status === "caution" ? "Options that pass your checks" : a.status === "insufficient" ? "Options we could check for you" : "Healthier options for you";

  const list = (items: Option[], checked: boolean) => (
    <ul className={s.cardGrid}>
      {items.map((x) => (
        <li key={x.id} className={s.stack}>
          <Link href={`/result/${x.id}`} className={s.listItem}>
            <span>
              <span className={s.listTitle}>{x.name}</span>
              <br />
              <span className={s.listSub}>
                {x.brand}
                {x.reasons.length ? ` · ${x.reasons.join(" · ")}` : ""}
              </span>
            </span>
            <span className={s.row3}>
              {!checked && <Pill tone="neutral">Not yet checked against pack</Pill>}
              <span className={s.listTitle}>{x.score}%</span>
            </span>
          </Link>
          <Link className={s.note} href={`/compare?a=${encodeURIComponent(p.id)}&b=${encodeURIComponent(x.id)}`}>
            Compare with {p.name}
          </Link>
        </li>
      ))}
    </ul>
  );

  if (!options) {
    if (!lookFor.length && !advice.length) return null;
    return <section className={s.stack} aria-label="What to look for">{tipBlocks()}</section>;
  }

  return (
    <section className={s.stack} aria-labelledby="alts">
      <h2 id="alts" className={s.cardTitle}>
        {none ? heading : `${heading} (${verified.length + unverified.length})`}
      </h2>

      {verified.length > 0 && (
        <>
          <p className={s.note}>
            Same category, checked against the pack by NutriLens, and they pass every check for your profile (each condition&apos;s
            limits, allergies and &quot;may contain&quot;). Ranked by match score only, never by commission.
          </p>
          {list(verified, true)}
        </>
      )}

      {unverified.length > 0 && (
        <>
          <p className={s.note}>
            {verified.length ? "More to consider: these" : "These"} look better for you from the information we have, but NutriLens
            staff haven&apos;t checked them against the pack yet.{" "}
            <strong>Read the pack&apos;s ingredients and allergy advice before you buy.</strong>
          </p>
          {list(unverified, false)}
        </>
      )}

      {none && (
        <div className={s.card}>
          <p>
            {NO_OPTIONS[noOptions].replace("{c}", p.categoryName.toLowerCase())}{" "}
            <Link href={browseHref}>{categorised ? `Browse ${p.categoryName.toLowerCase()}` : "Browse all products"}</Link> or scan
            another product. Know one we&apos;re missing? <Link href="/submit">Add it</Link>.
          </p>
        </div>
      )}

      {tips && tipBlocks()}
    </section>
  );

  function tipBlocks() {
    return (
      <>
      {lookFor.length > 0 && (
        <div className={s.card}>
          <h3 className={s.cardTitle}>What to look for instead</h3>
          <ul>
            {lookFor.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
          <p className={s.note}>These are the green (low) levels on front-of-pack labels.</p>
        </div>
      )}

      {advice.length > 0 && (
        <div className={s.card}>
          <h3 className={s.cardTitle}>Shopping tips for your needs</h3>
          {/* Shown open, not folded under headings that looked empty (fix plan P4-11). */}
          {advice.map((x) => (
            <div key={x.id}>
              <h4 className={s.listTitle}>{x.title}</h4>
              <ul>
                {x.tips.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            </div>
          ))}
          <p className={s.note}>Product information, not medical advice. Your doctor or dietitian&apos;s advice comes first.</p>
        </div>
      )}
      </>
    );
  }
}
