import Link from "next/link";
import { wantsBetterOption, type NoOptionsReason } from "@nutrilens/rules";
import type { OptionBrief, ResultSnapshot } from "@/lib/catalogue-types";
import type { Advice } from "@/server/ai-advice";
import { OptionWhy } from "./ai-advice";
import { CompareLink } from "./compare-link";
import { OptionOffers } from "./offers-slot";
import { ResultThumb } from "./product-panels";
import { ResultRow } from "./result-row";
import r from "./result.module.css";
import s from "./ui.module.css";

type Option = OptionBrief;

/** How many options show before "See all": enough to choose from without pushing the page down. */
const FIRST = 2;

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

/** How many products the options block offers: the "See n better options" step under the verdict counts the same cards. */
export function optionCount(snap: ResultSnapshot): number {
  if (!wantsBetterOption(snap.assessment)) return 0;
  const main = snap.alternatives.length + (snap.unverifiedOptions?.length ?? 0);
  return (main || (snap.nearMatches?.length ?? 0)) + (snap.swaps?.length ?? 0);
}

/**
 * Healthier options for a product that isn't a good fit (F8): verified alternatives first,
 * then products NutriLens hasn't checked yet (clearly labelled), then what to look for on
 * a label and tips for each of the person's needs. Ranked by match score only, never by
 * commission (C1).
 */
/**
 * `show`: "options" for the alternatives (high on the page), "tips" for what to look for and the
 * shopping tips, which go below the nutrition table so it stays near the top on a phone
 * (Retest 1 N10), as rows of the reference list. Without it, both.
 *
 * `impressionId`: set only on a stored result of someone who opted in to recommendation events
 * (docs/recommender.md). It rides on the links of the options (not near matches or swaps), so the
 * server can record which one was opened.
 *
 * `why`: advice written by AI for this person (ai-advice.ts), still on its way. Each option it
 * has a sentence for gets it under its reasons; the options themselves never wait for it.
 */
export function BetterOptions({ snap, show, impressionId, why, who }: { snap: ResultSnapshot; show?: "options" | "tips"; impressionId?: string; why?: Promise<Advice | null>; who?: string | null }) {
  const { product: p, assessment: a } = snap;
  if (!wantsBetterOption(a)) return null;
  // Checked for one of the people the account shops for: the sentences name them ("for Tobi",
  // "Tobi's profile"). "Before you buy" stays: the reader is still the one buying.
  const say = (t: string) => (who ? t.replace(/\bfor you\b/g, `for ${who}`).replace(/\byour\b/g, `${who}'s`) : t);
  const options = show !== "tips";
  const tips = show !== "options";
  const verified = snap.alternatives;
  const unverified = snap.unverifiedOptions ?? [];
  const near = snap.nearMatches ?? [];
  const swaps = snap.swaps ?? [];
  const lookFor = snap.lookFor ?? [];
  const advice = snap.advice ?? [];
  const none = verified.length === 0 && unverified.length === 0;
  const categorised = p.categoryId !== "uncategorised";
  const browseHref = categorised ? `/search?category=${encodeURIComponent(p.categoryId)}` : "/search";
  const noOptions = snap.noOptions ?? (categorised ? "unknown" : "no_category");
  // "Healthier" compares two scores. A Not suitable or Not enough data product has none, so
  // the options are named for what they actually are (audit H3).
  const heading = say(
    a.status === "not_suitable" || a.status === "caution" ? "Options that pass your checks" : a.status === "insufficient" ? "Options we could check for you" : "Healthier options for you",
  );

  // One card per option: picture, brand and name, its score beside this product's, the reason,
  // then where to buy and Compare inside the card (UI review 2026-12-04).
  const list = (items: Option[], checked: boolean | "own", imp?: string) => (
    <ul className={s.cardGrid}>
      {items.map((x) => {
        return (
          <li key={x.id} className={r.option}>
            {/* With an impression id the page records the tap when it is opened: never prefetched. */}
            <Link href={imp ? `/result/${x.id}?imp=${imp}` : `/result/${x.id}`} prefetch={imp ? false : undefined} className={r.optionMain}>
              <ResultThumb name={x.name} src={x.image ?? null} />
              <span className={r.optionBody}>
                {x.brand && <span className={r.optionBrand}>{x.brand}</span>}
                <span className={`${s.listTitle} ${r.optionName}`}>{x.name}</span>
                {x.reasons.length > 0 && <span className={s.listSub}>{x.reasons.join(" · ")}</span>}
              </span>
              <span className={r.optionScore}>
                <strong>{x.score}%</strong>
                <span>match</span>
              </span>
            </Link>
            {why && <OptionWhy advice={why} id={x.id} />}
            {x.shortfall?.length ? (
              <p className={r.advice}>
                <strong>Not a perfect match:</strong> {say(x.shortfall.join(" "))}
              </p>
            ) : null}
            {/* Where to buy, on the option itself (fix list 2026-11-28 P0-2). Joined after ranking (C1). */}
            <OptionOffers productId={x.id} name={x.name} brand={x.brand} />
            <p className={r.optionFoot}>
              {a.score !== null && <span>This product: {a.score}%</span>}
              <CompareLink href={`/compare?a=${encodeURIComponent(p.id)}&b=${encodeURIComponent(x.id)}`} impressionId={imp} candidateId={x.id}>
                Compare the two
              </CompareLink>
            </p>
          </li>
        );
      })}
    </ul>
  );

  if (!options) {
    if (!lookFor.length && !advice.length) return null;
    return tipBlocks(true);
  }

  // One group after another: checked against the pack, not checked yet, water, then near misses.
  // The first two options show; the rest of that group and the other groups open on a tap.
  const groups: { key: string; head: React.ReactNode; items: Option[]; checked: boolean | "own"; imp?: string }[] = [
    {
      key: "verified",
      head: (
        <p className={s.note}>
          {say("Same category, checked against the pack by NutriLens, and they pass every check for your profile")} (each condition&apos;s
          limits, allergies and &quot;may contain&quot;). Ranked by match score only, never by commission.
        </p>
      ),
      items: verified,
      checked: true,
      imp: impressionId,
    },
    {
      key: "unverified",
      head: (
        <p className={r.advice}>
          {verified.length ? "More to consider: these" : "These"} {say("look better for you")} from the information we have, but NutriLens
          staff haven&apos;t checked them against the pack yet.{" "}
          <strong>Read the pack&apos;s ingredients and allergy advice before you buy.</strong>
        </p>
      ),
      items: unverified,
      checked: false,
      imp: impressionId,
    },
    {
      key: "swaps",
      head: (
        <>
          <h3 className={s.cardTitle}>Swap it for water</h3>
          <p className={s.note}>{say("The best swap for a sugary drink: no sugar and no calories. These pass every check for your profile.")}</p>
        </>
      ),
      items: swaps,
      checked: "own" as const,
    },
    {
      key: "near",
      head: (
        <>
          <h3 className={s.cardTitle}>Better, but not a perfect match</h3>
          <p className={r.advice}>
            {say("Same category and better for you than this one, but each misses at least one check for your profile; the reason is on each.")}{" "}
            {say("None of them fails your allergy or")} &quot;may contain&quot; checks. <strong>Read the pack before you buy.</strong>
          </p>
        </>
      ),
      items: none ? near : [],
      checked: "own" as const,
    },
  ].filter((g) => g.items.length > 0);
  const [top, ...others] = groups;
  const total = groups.reduce((n, g) => n + g.items.length, 0);

  return (
    <section className={s.stack} aria-labelledby="alts">
      <h2 id="alts" className={r.sectionTitle}>
        {/* Counts every card below, water swaps included: the same number as the step under the verdict. */}
        {none ? heading : `${heading} (${verified.length + unverified.length + swaps.length})`}
      </h2>

      {none && (
        <div className={s.card}>
          <p>
            {say(NO_OPTIONS[noOptions].replace("{c}", p.categoryName.toLowerCase()))}{" "}
            {near.length ? (
              <>The closest we have are below.</>
            ) : (
              <>
                <Link href={browseHref}>{categorised ? `Browse ${p.categoryName.toLowerCase()}` : "Browse all products"}</Link> or scan
                another product. Know one we&apos;re missing? <Link href="/submit">Add it</Link>.
              </>
            )}
          </p>
        </div>
      )}

      {top && (
        <>
          {top.head}
          {list(top.items.slice(0, FIRST), top.checked, top.imp)}
          {total > Math.min(FIRST, top.items.length) && (
            <details className={`${r.fold} ${r.moreFold}`}>
              <summary>See all {total} options</summary>
              <div className={s.stack}>
                {top.items.length > FIRST && list(top.items.slice(FIRST), top.checked, top.imp)}
                {others.map((g) => (
                  <div key={g.key} className={s.stack}>
                    {g.head}
                    {list(g.items, g.checked, g.imp)}
                  </div>
                ))}
              </div>
            </details>
          )}
        </>
      )}

      {tips && tipBlocks()}
    </section>
  );

  /** `folded`: below the nutrition, where the tips are reference reading, each opens on a tap. */
  function tipBlocks(folded = false) {
    const block = (title: string, fact: string, body: React.ReactNode) =>
      folded ? (
        <ResultRow title={title} fact={fact}>
          {body}
        </ResultRow>
      ) : (
        <div className={s.card}>
          <h3 className={s.cardTitle}>{title}</h3>
          {body}
        </div>
      );
    return (
      <>
        {lookFor.length > 0 &&
          block(
            "What to look for instead",
            "The levels to check on the label",
            <>
              <ul className={s.evidence}>
                {lookFor.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
              <p className={s.note}>These are the green (low) levels on front-of-pack labels.</p>
            </>,
          )}
        {advice.length > 0 &&
          block(
            say("Shopping tips for your needs"),
            advice.map((x) => x.title).join(", "),
            <>
              {advice.map((x) => (
                <div key={x.id}>
                  <h4 className={s.listTitle}>{x.title}</h4>
                  <ul className={s.evidence}>
                    {x.tips.map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ul>
                </div>
              ))}
              <p className={s.note}>Product information, not medical advice. Your doctor or dietitian&apos;s advice comes first.</p>
            </>,
          )}
      </>
    );
  }
}
