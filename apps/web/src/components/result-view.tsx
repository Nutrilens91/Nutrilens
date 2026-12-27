import Link from "next/link";
import { generalLabel, matchLabel, type Evidence, type RulesConfig } from "@nutrilens/rules";
import { aboutPerson } from "@/lib/about-person";
import { matchConfidence, trustOf, type ResultSnapshot } from "@/lib/catalogue-types";
import { completenessView } from "@/lib/completeness";
import r from "./result.module.css";
import type { Advice } from "@/server/ai-advice";
import type { DayContext } from "@/server/personal-context";
import { AiReview } from "./ai-advice";
import { BetterOptions, optionCount } from "./better-options";
import { DayFitCard } from "./day-fit";
import { OffersSlot } from "./offers-slot";
import { FoodinfoAttribution, IngredientsPanel, NutritionPanel, OffAttribution, ProductFacts, ProductHero, StatusCard } from "./product-panels";
import { ShareButton } from "./share-button";
import s from "./ui.module.css";

/** A match on what the person must avoid, in any strength: with one of these there is no "nothing found". */
const AVOID_HIT: ReadonlySet<Evidence["code"]> = new Set(["allergen", "custom_avoid", "intolerance", "trace", "possible"]);

/** Evidence that makes a Not suitable verdict a hard stop: allergies and the person's own avoid words. */
const HARD_STOP: ReadonlySet<Evidence["code"]> = new Set(["allergen", "custom_avoid"]);

/**
 * The personal result page body (F8). Rendered from a snapshot: either a stored scan (as it
 * was at the time) or a live one. PRIVATE pages only; public pages use the general rating.
 */
export function ResultView({
  snap,
  live,
  rules,
  afterStatus,
  actions,
  nextStep,
  explain,
  impressionId,
  day,
  checkedFor,
  forPerson,
  who,
  why,
  ask,
  estimate,
  web,
}: {
  /** The estimated rating (estimate.tsx), when the record is too thin for one: it leads, and what is missing folds away. */
  estimate?: React.ReactNode;
  /** What the web adds to a rated product (estimate.tsx). */
  web?: React.ReactNode;
  /** "Ask about this product" (ask-card.tsx), after the better options. */
  ask?: React.ReactNode;
  /** Advice written by AI, on its way: its sentence per better option (BetterOptions). */
  why?: Promise<Advice | null>;
  /**
   * "For you, today" (day-fit.tsx): the person's limits and what they logged today. With it, a
   * product that could be rated leads with the verdict for the amount they will eat, and the
   * per-100 g rating moves into a fold below. `scanId`: a stored result, so the amount can be logged.
   */
  day?: { ctx: DayContext; scanId?: string; /** Already in the food log from this result: the card then speaks of one more. */ logged?: boolean } | null;
  /**
   * The allergies, intolerances and avoid words this result was checked against, by name. Only
   * when the profile hasn't changed since: then "nothing found" can be said about each.
   */
  checkedFor?: readonly string[];
  /** "Who is this for?": the account holder and the people they shop for (person-switch.tsx). */
  forPerson?: React.ReactNode;
  /** The first name of the person this was checked for; null or absent for the account holder. */
  who?: string | null;
  snap: ResultSnapshot;
  live: boolean;
  rules?: RulesConfig;
  /** Shown right under the verdict, e.g. the "Did you eat this?" log panel (F13). */
  afterStatus?: React.ReactNode;
  /** Extra buttons in the next-step row under the verdict, e.g. Save (F15). */
  actions?: React.ReactNode;
  /** The page's own step in that row, e.g. "Add to my history" on a live result. */
  nextStep?: React.ReactNode;
  /** The plain-language explanation (ai-explanation.tsx), straight under the verdict. */
  explain?: React.ReactNode;
  /** A stored result of someone who opted in to recommendation events: see BetterOptions. */
  impressionId?: string;
}) {
  const { product: p } = snap;
  // For someone the account shops for, the rules' reasons are said about them, by name.
  const a = who ? { ...snap.assessment, evidence: snap.assessment.evidence.map((e) => ({ ...e, text: aboutPerson(e.text, who) })) } : snap.assessment;
  const conf = matchConfidence(snap.method, p.source, trustOf(p) === "pack_checked");
  const done = completenessView(p);
  // An allergy, intolerance or avoid-word match that decides the verdict (fix list 2026-11-28 P1-7).
  const allergyStop = a.status === "not_suitable" ? a.evidence.filter((e) => HARD_STOP.has(e.code)) : [];
  // No "where to buy" under a Not suitable result, or for supplements and infant formula.
  const buyable = a.status !== "not_suitable" && a.status !== "not_assessed";
  // The one next step under the verdict: when this isn't a good fit, the better options.
  const better = optionCount(snap);
  // The day verdict leads only where the rules gave a rating: never over Not suitable, Not
  // enough data or Not rated. With Caution, the caution stays first.
  const dayLead = day && (a.status === "scored" || a.status === "caution") && !a.underReview ? day : null;
  const label = matchLabel(a);
  const nothingFound = a.personal && a.status === "scored" && !a.unchecked && !!checkedFor?.length && !a.evidence.some((e) => AVOID_HIT.has(e.code));
  const steps = (
    <>
      {better > 0 && (
        <a className={dayLead?.scanId ? s.btnSecondary : s.btn} href="#alts">
          {better === 1 ? "See 1 better option" : `See ${better} better options`}
        </a>
      )}
      {nextStep}
      {actions}
    </>
  );

  return (
    <>
      {allergyStop.length > 0 && (
        <section className={r.hardStop} role="alert" aria-labelledby="hard-stop">
          <h2 id="hard-stop" className={r.hardStopTitle}>
            Not suitable for {who ?? "you"}: don&apos;t {p.kind === "drink" ? "drink" : "eat"} this
          </h2>
          <ul>
            {allergyStop.map((e) => (
              <li key={e.text}>{e.text}</li>
            ))}
          </ul>
          <p>
            Always check the pack too: recipes change. <a href="/help/allergies">Living with a severe allergy</a>
          </p>
        </section>
      )}
      <ProductHero product={p}>
        {p.barcode && (
          <p className={s.row3}>
            <span className={`${s.note} ${s.mono}`}>Barcode {p.barcode}</span>
          </p>
        )}
      </ProductHero>

      <div className={s.split}>
        <div className={s.splitMain}>
          {forPerson}
          {dayLead ? (
            <>
              {a.status === "caution" && <StatusCard assessment={a} packNote shownAbove={allergyStop} />}
              {/* The verdict for the amount they will eat, today; the next steps sit in its row. */}
              <DayFitCard ctx={dayLead.ctx} scanId={dayLead.scanId} logged={dayLead.logged} poor={label === "Poor match"} caution={a.status === "caution"}>
                {better > 0 || nextStep || actions ? steps : null}
              </DayFitCard>
              {nothingFound && (
                <p className={r.checked} role="note">
                  {/* Their profile first, then what was found (tester feedback 2026-12-23). */}
                  <strong>
                    {who ? `${who}'s` : "Your"} health profile says to avoid {new Intl.ListFormat("en", { type: "conjunction" }).format(checkedFor!)}. None found in this product.
                  </strong>{" "}
                  NutriLens checked the ingredients and the &ldquo;may contain&rdquo; line, by fixed rules, never by AI. Still read the
                  pack: recipes change.
                </p>
              )}
              {/* The rating per 100 g (or per portion), with its reasons: open when the ingredients
                  raised something the day's bars can't show. */}
              {a.status === "scored" && (
                <details className={r.fold} open={(a.flags?.length ?? 0) > 0}>
                  <summary>
                    {a.portion ? "How it rates per portion" : `How it rates per 100 ${p.kind === "drink" ? "ml" : "g"}`}: {label}
                    {a.score !== null ? ` (${a.score}%)` : ""}
                  </summary>
                  <StatusCard assessment={a} packNote={false} shownAbove={allergyStop} />
                </details>
              )}
            </>
          ) : (
            <>
              {estimate ? (
                <>
                  {estimate}
                  <details className={r.fold}>
                    <summary>What our own record is missing</summary>
                    <StatusCard assessment={a} packNote={false} shownAbove={allergyStop} />
                  </details>
                </>
              ) : (
                <StatusCard assessment={a} packNote={allergyStop.length === 0} shownAbove={allergyStop} />
              )}
              {/* What to do next, straight under the verdict (UI review 2026-12-04). */}
              {(better > 0 || nextStep || actions) && <div className={r.nextStep}>{steps}</div>}
            </>
          )}
          {/* The AI's own review, when it raised something the rules did not (ai-advice.tsx). */}
          {why && <AiReview advice={why} who={who} />}
          {web}
          {/* The log sits with the buttons it belongs to, before the optional explanation
              (tester feedback 2026-12-23: the button for logging food was hard to find). */}
          {afterStatus}
          {/* Advice already written for them comes first. The offers to switch AI on or ask for an
              explanation wait until after the better options, so the page isn't two opt-in boxes
              deep before it gets to them. */}
          {why && explain}

          {/* Order (fix list 2026-11-28): verdict and reasons, options and where to buy, nutrition, then the rest. */}
          <BetterOptions snap={snap} show="options" impressionId={impressionId} why={why} who={who} />
          {/* Offers are joined after ranking: nothing in them can change the result above (C1). */}
          {buyable && <OffersSlot product={p} />}
          {!why && explain}
          {ask}

          {/* Full width each: the label table needs the room when it is opened. */}
          <NutritionPanel product={p} generalText={generalLabel(snap.generalScore, p)} rules={rules} rated={a.status !== "not_assessed"} />
          <IngredientsPanel product={p} chips={snap.chips} />
          <BetterOptions snap={snap} show="tips" who={who} />
          <ProductFacts product={p} />
          {p.source === "off" && <OffAttribution href={p.sourceRef} checked={trustOf(p) === "pack_checked"} />}
          {p.source === "foodinfo" && <FoodinfoAttribution checked={trustOf(p) === "pack_checked"} />}
        </div>

        <aside className={s.splitAside} aria-label="About this result">
          <div className={s.card}>
            <p className={s.cardTitle}>Actions</p>
            <div className={r.actions}>
              <Link className={s.btnSecondary} href={`/compare?a=${encodeURIComponent(p.id)}`}>
                Compare
              </Link>
              <ShareButton productId={p.id} title={p.name} />
              <Link className={s.btnSecondary} href={`/report?product=${encodeURIComponent(p.id)}`}>
                Report a problem
              </Link>
            </div>
          </div>
          <div className={s.grid2}>
            <div className={s.card}>
              <p className={s.note}>Product match</p>
              <p className={s.cardTitle}>{conf.level === "high" ? "Confident" : "Check the pack"}</p>
              <p className={s.note}>{conf.text}</p>
            </div>
            <div className={s.card}>
              <p className={s.note}>Data completeness</p>
              <p className={s.cardTitle}>
                {done.have} of {done.total} fields
              </p>
              {/* Worked out for this product, naming what is missing (fix list 2026-11-28 P1-5). */}
              <p className={s.note}>{done.missing.length ? `Missing: ${done.missing.join(", ")}.` : "Name, brand, pack size, ingredients, full nutrition panel and category are all on record."}</p>
            </div>
          </div>

          <p className={s.note}>
            {live ? "Checked just now" : `Checked ${new Date(snap.createdAt).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" })}`}{" "}
            · <Link href="/rules">rules version {a.rulesVersion}</Link>
            {a.engineVersion && a.engineVersion !== a.rulesVersion ? ` (engine ${a.engineVersion})` : ""} · product data version {p.versionNo}.
            Product information, not medical advice.
          </p>
        </aside>
      </div>
    </>
  );
}
