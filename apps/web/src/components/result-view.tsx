import Link from "next/link";
import { dayFit, generalLabel, matchLabel, ORIGIN_WARNING, type Evidence, type RulesConfig } from "@nutrilens/rules";
import { aboutPerson } from "@/lib/about-person";
import { matchConfidence, trustOf, type ResultSnapshot } from "@/lib/catalogue-types";
import { completenessView } from "@/lib/completeness";
import { verdictReasons } from "@/lib/verdict-reasons";
import { toneForAssessment } from "@/lib/view";
import type { Advice } from "@/server/ai-advice";
import type { DayContext } from "@/server/personal-context";
import { AiReview } from "./ai-advice";
import { BetterOptions, optionCount } from "./better-options";
import { DayBarsRow, DayFitProvider, DayVerdictCard } from "./day-fit";
import { OffersSlot } from "./offers-slot";
import { EvidenceGroups, FoodinfoAttribution, IngredientsRow, NutritionCard, NutritionRow, OffAttribution, ProductFactsBody, ProductHero, verdictLede } from "./product-panels";
import { ResultRow } from "./result-row";
import r from "./result.module.css";
import { ShareButton } from "./share-button";
import s from "./ui.module.css";

/** A match on what the person must avoid, in any strength: with one of these there is no "nothing found". */
const AVOID_HIT: ReadonlySet<Evidence["code"]> = new Set(["allergen", "custom_avoid", "intolerance", "trace", "possible"]);

/** Evidence that makes a Not suitable verdict a hard stop: allergies and the person's own avoid words. */
const HARD_STOP: ReadonlySet<Evidence["code"]> = new Set(["allergen", "custom_avoid"]);

/**
 * The personal result page body (F8). Rendered from a snapshot: either a stored scan (as it
 * was at the time) or a live one. PRIVATE pages only; public pages use the general rating.
 *
 * Layout (2026-12-28, "it feels like a lot and core details could be missed"):
 * 1. One verdict card: can I have this, how much, why, and what next. Every safety message is in
 *    it, and none of them is ever folded: the allergy stop, traces, the AI's caution, web warnings.
 * 2. The nutrition tiles.
 * 3. Two better options, then advice.
 * 4. Everything else as rows (result-row.tsx) that show their key fact while closed.
 */
export function ResultView({
  snap,
  live,
  rules,
  afterStatus,
  save,
  nextStep,
  advice,
  explain,
  impressionId,
  day,
  checkedFor,
  forPerson,
  who,
  why,
  estimate,
  tell,
  webAlert,
  webRow,
}: {
  /** The estimated rating (estimate.tsx), when the record is too thin for one: it is then the verdict card, ending with `footer`. */
  estimate?: (footer: React.ReactNode) => React.ReactNode;
  /** The main step when the record is too thin: say what the pack says (ask-float.tsx). */
  tell?: React.ReactNode;
  /** What the web warns about a rated product, inside the verdict card, and its background, as a row (estimate.tsx). */
  webAlert?: React.ReactNode;
  webRow?: React.ReactNode;
  /** Advice written by AI, on its way: its sentence per better option (BetterOptions). */
  why?: Promise<Advice | null>;
  /**
   * "For you, today" (day-fit.tsx): the person's limits and what they logged today. With it, a
   * product that could be rated leads with the verdict for the amount they will eat, with the
   * product's own rating beside it. `scanId`: a stored result, so the amount can be logged.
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
  /** The Save button (F15), first of the page's actions. */
  save?: React.ReactNode;
  /** The page's own step in the verdict card, e.g. "I ate this: log it" on a live result. */
  nextStep?: React.ReactNode;
  /** "What I would do" (ai-advice.tsx), after the better options. */
  advice?: React.ReactNode;
  /** The plain-language explanation (ai-explanation.tsx), a row until it is asked for. */
  explain?: React.ReactNode;
  /** A stored result of someone who opted in to recommendation events: see BetterOptions. */
  impressionId?: string;
}) {
  const { product: p } = snap;
  // For someone the account shops for, the rules' reasons are said about them, by name.
  const a = who ? { ...snap.assessment, evidence: snap.assessment.evidence.map((e) => ({ ...e, text: aboutPerson(e.text, who) })) } : snap.assessment;
  const conf = matchConfidence(snap.method, p.source, trustOf(p) === "pack_checked");
  const done = completenessView(p);
  const label = matchLabel(a);
  // An allergy, intolerance or avoid-word match that decides the verdict (fix list 2026-11-28 P1-7).
  const allergyStop = a.status === "not_suitable" ? a.evidence.filter((e) => HARD_STOP.has(e.code)) : [];
  // No "where to buy" under a Not suitable result, or for supplements and infant formula.
  const buyable = a.status !== "not_suitable" && a.status !== "not_assessed";
  const better = optionCount(snap);
  // The day verdict leads only where the rules gave a rating: never over Not suitable, Not
  // enough data or Not rated. With Caution, the caution is said in the same card.
  const poor = label === "Poor match";
  const caution = a.status === "caution";
  const dayFits = (d: DayContext) => dayFit(d.per100, d.choices.choices[d.choices.initial] ?? d.choices.choices[0]!, d.targets, d.eaten, { poor, caution }) !== null;
  const dayLead = day && (a.status === "scored" || caution) && !a.underReview && dayFits(day.ctx) ? day : null;
  const nothingFound = a.personal && a.status === "scored" && !a.unchecked && !!checkedFor?.length && !a.evidence.some((e) => AVOID_HIT.has(e.code));
  const { shown, hidden } = verdictReasons(a.evidence);
  const foreign = !!a.originUnconfirmed;
  const data = a.evidence.filter((e) => e.code === "data" && e.text !== ORIGIN_WARNING);
  const names = (list: readonly string[]) => new Intl.ListFormat("en", { type: "conjunction" }).format(list);

  const steps = (
    <>
      {tell}
      {better > 0 && (
        <a className={dayLead?.scanId || tell ? s.btnSecondary : s.btn} href="#alts">
          {better === 1 ? "See 1 better option" : `See ${better} better options`}
        </a>
      )}
      {nextStep}
    </>
  );
  const hasSteps = better > 0 || !!nextStep || !!tell;
  const reasons = (
    <>
      <ul className={r.marks}>
        {!estimate &&
          shown.map((e) => {
            const good = e.code === "positive" || e.code === "clear";
            return (
              <li key={e.code + e.text}>
                <Mark good={good} />
                <span>{e.text}</span>
              </li>
            );
          })}
        {nothingFound && (
          <li>
            <Mark good />
            {/* Their profile first, then what was found (tester feedback 2026-12-23). */}
            <span>
              {who ? `${who}'s` : "Your"} health profile says to avoid {names(checkedFor!)}. None found in this product.
            </span>
          </li>
        )}
        {a.unchecked && !!checkedFor?.length && (
          <li>
            <Mark />
            <span>
              <strong>Not checked for {names(checkedFor)}:</strong> NutriLens has no ingredient list it can read for this product.
            </span>
          </li>
        )}
      </ul>
      {why && <AiReview advice={why} who={who} />}
      {webAlert}
      {/* No proof of the Nigerian recipe: said with the score it qualifies (P1-2). */}
      {foreign && (
        <p className={r.originWarning} role="note">
          <strong>Estimate: </strong>
          {ORIGIN_WARNING}
        </p>
      )}
    </>
  );
  const foot = (
    <p className={r.verdictFoot}>
      Always check the physical pack too: recipes change. Product information, not medical advice.
      {(a.status === "not_suitable" || caution) && (
        <>
          {" "}
          <a href="/help/allergies">Living with a severe allergy</a>
        </>
      )}
    </p>
  );
  const score = (
    <p className={`${s.score} ${r.scoreSmall}`}>
      {a.score !== null && <span className={s.scoreNum}>{a.score}%</span>}
      <span className={a.score !== null ? s.scoreName : r.scoreWord}>
        {label}
        {foreign && a.score !== null ? " (estimate)" : ""}
      </span>
    </p>
  );

  const verdict = allergyStop.length > 0 ? (
    <section className={r.hardStop} aria-labelledby="hard-stop">
      <div role="alert">
        <h2 id="hard-stop" className={r.hardStopTitle}>
          Not suitable for {who ?? "you"}: don&apos;t {p.kind === "drink" ? "drink" : "eat"} this
        </h2>
      </div>
      {reasons}
      {hasSteps && <div className={r.nextStep}>{steps}</div>}
      {foot}
    </section>
  ) : estimate ? (
    estimate(
      <>
        {reasons}
        {hasSteps && <div className={r.nextStep}>{steps}</div>}
        {foot}
      </>,
    )
  ) : dayLead ? (
    <DayVerdictCard scanId={dayLead.scanId} score={score} steps={hasSteps ? steps : null} foot={foot}>
      {reasons}
      {!a.personal && (
        <p className={r.advice}>
          <a href="/profile#needs">Add your health needs</a> to have every product checked against your allergies and conditions.
        </p>
      )}
    </DayVerdictCard>
  ) : (
    <section className={`${s.status} ${s[toneForAssessment(a)]}`} aria-labelledby="verdict">
      <div className={s.statusHead}>
        <div>
          <p className={s.statusKicker}>{a.personal ? `For ${who ? `${who}'s` : "your"} profile` : "General assessment"}</p>
          <h2 id="verdict" className={s.statusLabel}>
            {label}
          </h2>
        </div>
        {a.score !== null && (
          <p className={`${s.score} ${r.scoreSmall}`}>
            <span className={s.scoreNum}>{a.score}%</span>
            <span className={s.scoreName}>
              {a.personal ? "Match score" : "General score"}
              {foreign ? " (estimate)" : ""}
            </span>
          </p>
        )}
      </div>
      <p className={r.lede}>{verdictLede(a, label, shown.length > 0, who)}</p>
      {reasons}
      {hasSteps && <div className={r.nextStep}>{steps}</div>}
      {foot}
    </section>
  );

  const per = a.portion ? "per portion" : `per 100 ${p.kind === "drink" ? "ml" : "g"}`;
  const body = (
    <div className={r.result}>
      <div className={r.resultMain}>
        <div className={r.first}>
          {verdict}
          {/* The log sits with the buttons it belongs to (tester feedback 2026-12-23). */}
          {afterStatus}
        </div>
        <div className={r.third}>
          <BetterOptions snap={snap} show="options" impressionId={impressionId} why={why} who={who} />
          {advice}
        </div>
      </div>

      <div className={r.resultSide}>
        <div className={r.second}>
          <NutritionCard product={p} rules={rules} rated={a.status !== "not_assessed"} />
        </div>
        <div className={r.fourth}>
          <div className={`${s.card} ${r.rowsCard}`}>
            {dayLead && <DayBarsRow />}
            <IngredientsRow product={p} chips={snap.chips} warn={a.evidence.some((e) => e.code === "trace" || e.code === "possible")} />
            <ResultRow
              title="Why this rating"
              fact={estimate ? "Our own record is too thin to rate" : `${label}${a.score !== null ? `, ${a.score}% ${per}` : ""}${hidden.length ? ` · ${hidden.length} more reason${hidden.length === 1 ? "" : "s"}` : ""}`}
            >
              <p className={s.note}>
                {a.personal ? `Checked against ${who ? `${who}'s` : "your"} profile` : "General assessment, the same for everyone"}, by fixed rules, never by AI.
              </p>
              <EvidenceGroups evidence={[...shown, ...hidden]} />
              {/* About the record, apart from the health verdict (Retest 1 N4, Retest 2). */}
              {data.length > 0 && (
                <div role="note">
                  <p className={s.note}>About this record</p>
                  <ul className={s.evidence}>
                    {data.map((e) => (
                      <li key={e.text}>{e.text}</li>
                    ))}
                  </ul>
                </div>
              )}
              {a.status !== "not_assessed" && (
                <p className={s.note}>
                  General rating: <strong>{generalLabel(snap.generalScore, p)}</strong>. For anyone, not personalised. Fat, saturated fat, sugar and salt use
                  UK FSA traffic-light thresholds; the calories band is a NutriLens guide.
                </p>
              )}
            </ResultRow>
            <NutritionRow product={p} rules={rules} rated={a.status !== "not_assessed"} />
            {explain}
            <BetterOptions snap={snap} show="tips" who={who} />
            {/* Offers are joined after ranking: nothing in them can change the result above (C1). */}
            {buyable && <OffersSlot product={p} row />}
            {webRow}
            <ResultRow title="About this product" fact={conf.level === "high" ? conf.text : "Check the name and size match your pack"}>
              {conf.level !== "high" && <p>{conf.text}</p>}
              <p className={s.note}>
                {p.barcode ? (
                  <>
                    Barcode <span className={s.mono}>{p.barcode}</span>.{" "}
                  </>
                ) : null}
                {/* Worked out for this product, naming what is missing (fix list 2026-11-28 P1-5). */}
                {done.have} of {done.total} data fields on record.{done.missing.length ? ` Missing: ${done.missing.join(", ")}.` : ""}
              </p>
              <ProductFactsBody product={p} />
            </ResultRow>
          </div>
          <div className={r.resultActions} role="group" aria-label="Actions">
            {save}
            <Link className={s.btnSecondary} href={`/compare?a=${encodeURIComponent(p.id)}`}>
              Compare
            </Link>
            <ShareButton productId={p.id} title={p.name} />
            <Link className={s.btnSecondary} href={`/report?product=${encodeURIComponent(p.id)}`}>
              Report a problem
            </Link>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <ProductHero product={p} />
      {forPerson}
      {dayLead ? (
        <DayFitProvider ctx={dayLead.ctx} logged={dayLead.logged} poor={poor} caution={caution}>
          {body}
        </DayFitProvider>
      ) : (
        body
      )}
      <footer className={r.pageFoot}>
        {p.source === "off" && <OffAttribution href={p.sourceRef} checked={trustOf(p) === "pack_checked"} />}
        {p.source === "foodinfo" && <FoodinfoAttribution checked={trustOf(p) === "pack_checked"} />}
        <p className={s.note}>
          {live ? "Checked just now" : `Checked ${new Date(snap.createdAt).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" })}`}{" "}
          · <Link href="/rules">rules version {a.rulesVersion}</Link>
          {a.engineVersion && a.engineVersion !== a.rulesVersion ? ` (engine ${a.engineVersion})` : ""} · product data version {p.versionNo}.
        </p>
      </footer>
    </>
  );
}

/** For or against, before a reason. The sentence says it too: this is never the only sign. */
function Mark({ good = false }: { good?: boolean }) {
  return (
    <span className={good ? r.markGood : r.markWarn} aria-hidden="true">
      {good ? "✓" : "!"}
    </span>
  );
}
