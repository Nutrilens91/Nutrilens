import { randomUUID } from "node:crypto";
import { portionFor, SENSITIVITY_NAMES, wantsBetterOption } from "@nutrilens/rules";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import f from "@/components/forms.module.css";
import { LogEntries } from "@/components/log-entries";
import { LogForm } from "@/components/log-form";
import r from "@/components/result.module.css";
import { AdviceSection } from "@/components/ai-advice";
import { AskFloat, AskOpener } from "@/components/ask-float";
import { ExplainSection } from "@/components/ai-explanation";
import { PersonSwitch } from "@/components/person-switch";
import { ResultView } from "@/components/result-view";
import { ProductEstimate, WebAlert, WebRow } from "@/components/estimate";
import { needsEstimate } from "@/lib/estimate";
import { withConflictParts } from "@/lib/ingredient-view";
import { typicalFor } from "@/server/estimates";
import { researchOn, researchProduct, targetOf } from "@/server/product-research";
import { SaveButton } from "@/components/save-button";
import s from "@/components/ui.module.css";
import { formatDay, formatWhen, logError, logNotice } from "@/lib/log-messages";
import { TodaySoFar } from "@/components/food-tracking";
import { getMyScan, isSaved, listLogsForScan, myRecConsent, needsOf, resultForPerson, toLocalInput } from "@/server/dal";
import { dayContext } from "@/server/personal-context";
import { askOn, MAX_PACK, MAX_QUESTION, suggestedQuestions } from "@/server/ask";
import { resultAdvice } from "@/server/result-advice";
import { logsFromLastHours, todayTracking } from "@/server/food-tracking";
import { explainInput } from "@/server/explain";
import { getActiveRules } from "@/server/rules-store";
import { requireOnboarded } from "@/server/session";
import { StaffProductLinks } from "@/components/staff-links";

export const metadata: Metadata = { title: "Result", robots: { index: false } };

type Props = {
  params: Promise<{ scanId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * A stored result (F8/F15), shown exactly as it was when scanned (B1). If the product data, the
 * rules or the person's needs have changed since (H16), say so and offer a re-check, which
 * creates a NEW scan. Someone else's scan id gives the same 404 as one that doesn't exist (W9).
 *
 * "Did you eat this?" logs against THIS scan (B2), with a quantity based on the pack size (F13).
 */
export default async function ScanPage({ params, searchParams }: Props) {
  const session = await requireOnboarded();
  const [{ scanId }, sp] = await Promise.all([params, searchParams]);
  const scan = await getMyScan(session, scanId);
  if (!scan) notFound();
  const changed = [
    scan.changed.product && "the product's data was updated",
    scan.changed.rules && "NutriLens's rules were updated",
    scan.changed.profile && "your health needs changed",
  ].filter(Boolean) as string[];

  const recheck = scan.removed ? (
    <p className={s.note} role="note">
      This product is no longer in NutriLens, so it can&apos;t be checked again. Read the pack before eating it.
    </p>
  ) : (
    <form method="post" action="/api/scans" className={s.listForm}>
      <input type="hidden" name="productId" value={scan.productId} />
      <input type="hidden" name="method" value="recheck" />
      <button type="submit" className={s.btnSecondary}>
        Re-check with today&apos;s data
      </button>
    </form>
  );

  if (!scan.snapshot) {
    return (
      <div className={s.page}>
        <p className={s.kicker}>{formatWhen(scan.createdAt)}</p>
        <h1 className={s.h1}>Earlier scan</h1>
        <p className={s.lead}>This scan was saved before NutriLens stored full results.</p>
        {recheck}
        <Link href="/history">Back to history</Link>
      </div>
    );
  }

  const p = scan.snapshot.product;
  const base = `/scans/${scan.id}`;
  // "Who is this for?": the account holder (the stored result), or one of the people they shop
  // for (?for=): the same product data, checked now against that person's needs.
  const who = await needsOf(session, typeof sp.for === "string" ? sp.for : null);
  const needs = who.needs;
  const forQuery = who.personId ? `for=${who.personId}` : "";
  const self = forQuery ? `${base}?${forQuery}` : base;
  const withQ = (q: string) => `${base}?${q}${forQuery ? `&${forQuery}` : ""}`;
  const [saved, entries, rules, recOptIn, recent, result] = await Promise.all([
    isSaved(session, p.id),
    listLogsForScan(session, scan.id, who.personId),
    getActiveRules(),
    myRecConsent(session),
    // The past week's entries: today's (Nigerian time) for the day card, the rest for the adviser.
    logsFromLastHours(session, 8 * 24, who.personId),
    who.personId ? resultForPerson(session, scan.snapshot, who.needs) : scan.snapshot,
  ]);
  // A result stored before chips said which part conflicts gets it now, from the same needs.
  const shown = who.personId || scan.changed.profile ? result : { ...result, chips: withConflictParts(result.chips, needs, rules) };
  const notEaten = sp.log === "no";
  // "Log what I ate" on a live result lands here with the log panel open (?log=open).
  const askedToLog = sp.log === "open";
  const notice = logNotice(sp.m);
  const error = logError(sp.e);
  const now = new Date();

  // Drinks and water are "had", not "eaten" (fix list 2026-11-28).
  const drink = p.kind === "drink";
  const notSuitable = shown.assessment.status === "not_suitable";
  const dayCtx = dayContext(p, needs, recent, { now, who: who.who, personId: who.personId });
  // The day card logs the chosen amount in one tap; this panel is for another amount or time.
  // What the web says about the product, never about the person (product-research.ts).
  const research = researchOn() ? researchProduct(session.userId, targetOf(p)) : undefined;
  const estimated = needsEstimate(shown.assessment);
  const typical = estimated ? await typicalFor(p) : null;
  const advice = await resultAdvice(session, { snap: shown, ctx: dayCtx, needs, who: who.who, recent, now, research });
  // No day verdict from the rules: the advice is a guide to the pack, and Ask starts from what the pack says.
  const packMode = advice.state === "on" && advice.mode === "pack";
  const tellHref = `/ask?scan=${scan.id}${forQuery ? `&${forQuery}` : ""}&tell=1`;
  const quickLog = !!dayCtx && (shown.assessment.status === "scored" || shown.assessment.status === "caution") && !shown.assessment.underReview;
  const logOpen = entries.length > 0 || !!notice || !!error || notEaten || askedToLog;
  const logTitle = entries.length ? (drink ? "Had it again?" : "Eaten again?") : drink ? "Did you have this?" : "Did you eat this?";
  const logPanel = (
    <section id="log" className={s.card} aria-labelledby="log-h">
      <h2 id="log-h" className={s.cardTitle}>
        {logTitle}
      </h2>
      {notice && (
        <p role="status" className={f.success}>
          {notice} <Link href="/insights">Open your food log</Link>
        </p>
      )}
      {error && (
        <p role="alert" className={f.error}>
          {error}
        </p>
      )}
      {entries.length > 0 && (
        <>
          <p className={s.note}>{`${who.who ? `Logged for ${who.who}` : "You logged this"} ${entries.length === 1 ? "once" : `${entries.length} times`} from this scan.`}</p>
          <LogEntries entries={entries} showProduct={false} next={self} />
          {/* Right after logging: today against their targets (food tracking, 2026-12-05). */}
          <TodaySoFar items={todayTracking(recent, needs, now)} />
        </>
      )}
      {notEaten ? (
        <p className={s.lead}>
          Okay, nothing logged.{" "}
          <Link href={`${self}#log`} scroll={false}>
            Log it after all
          </Link>
        </p>
      ) : (
        <LogForm
          scanId={scan.id}
          personId={who.personId ?? undefined}
          clientId={randomUUID()}
          product={{ kind: p.kind, packSize: p.packSize, nutr: p.nutr, name: p.name, categoryId: p.categoryId, categoryName: p.categoryName, portion: portionFor(p) }}
          maxTime={toLocalInput(new Date(now.getTime() + 60_000))}
          minTime={toLocalInput(new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000))}
          notEatenHref={`${withQ("log=no")}#log`}
        />
      )}
      <p className={s.note}>
        Estimated from the label{p.packSize > 0 ? ` and the ${p.packSize} ${p.kind === "drink" ? "ml" : "g"} pack` : ""}. Product information, not
        medical advice.
      </p>
    </section>
  );

  return (
    <div className={s.page}>
      {changed.length > 0 && !who.personId && (
        <div className={s.banner} role="note">
          <p>
            This result is from {formatDay(scan.createdAt)}. Since then, {changed.join(", and ")}.
          </p>
          {recheck}
        </div>
      )}
      <ResultView
        snap={shown}
        live={false}
        estimate={
          estimated
            ? (footer) => <ProductEstimate product={p} base={shown.assessment} typical={typical} research={research ?? null} needs={needs} rules={rules} who={who.who} footer={footer} />
            : undefined
        }
        // Too thin to rate: what the pack says is the way to a real check.
        tell={
          estimated && (advice.ask || !askOn()) ? (
            <AskOpener className={s.btn} href={tellHref}>
              Type what the pack says
            </AskOpener>
          ) : undefined
        }
        webAlert={!estimated && research ? <WebAlert product={p} base={shown.assessment} research={research} needs={needs} rules={rules} who={who.who} /> : undefined}
        webRow={!estimated && research ? <WebRow research={research} /> : undefined}
        day={dayCtx ? { ctx: dayCtx, scanId: scan.id, logged: entries.length > 0 } : null}
        // "Nothing found" is said only about the needs this result was checked against.
        checkedFor={who.personId || !scan.changed.profile ? [...needs.sensitivities.map((x) => SENSITIVITY_NAMES[x] ?? x), ...(needs.customAvoid ?? [])] : undefined}
        who={who.who}
        forPerson={<PersonSwitch base={base} people={who.people} current={who.personId} />}
        rules={rules}
        // Only for someone who opted in to recommendation events: the scan is the impression.
        impressionId={recOptIn && !who.personId ? scan.id : undefined}
        why={advice.state === "on" ? advice.advice : undefined}
        advice={
          advice.state === "on" ? (
            <AdviceSection advice={advice.advice} who={who.who} mode={advice.mode} tellHref={packMode && !estimated ? tellHref : undefined} brief />
          ) : undefined
        }
        // Advice written for them replaces the on-request explanation.
        explain={advice.state === "on" ? undefined : <ExplainSection input={explainInput(p, shown.assessment, shown.generalScore)} requested={sp.explain === "1"} href={`${withQ("explain=1")}#explain`} row />}
        // Logging is always straight under the verdict, whatever the verdict: what someone ate
        // belongs in their record (owner, 2026-12-05; before, a Not suitable product's log sat at
        // the very end). When this isn't a good fit it is one tap away, so the better options stay
        // in view; it opens by itself once there is something in it.
        afterStatus={
          quickLog || wantsBetterOption(shown.assessment) || notSuitable ? (
            <details id="log-fold" className={`${r.fold} ${r.logFold}`} open={logOpen}>
              <summary>
                {quickLog
                  ? "Log a different amount or time"
                  : notSuitable
                    ? drink
                      ? "Had it anyway? Log it"
                      : "Ate it anyway? Log it"
                    : drink
                      ? "I had this: log it"
                      : "I ate this: log it"}
              </summary>
              {logPanel}
            </details>
          ) : (
            logPanel
          )
        }
        save={scan.removed ? undefined : <SaveButton productId={p.id} saved={saved} next={self} />}
      />
      {changed.length === 0 && recheck}
      {/* F2: staff shortcuts (a removed product is restored from Admin → Removed products). */}
      {!scan.removed && (session.role === "admin" || session.role === "reviewer") && <StaffProductLinks productId={p.id} />}
      {(advice.ask || advice.state === "offer") && (
        <AskFloat
          on={advice.ask}
          target={{ scan: scan.id, for: who.personId ?? undefined }}
          productName={p.name}
          suggestions={suggestedQuestions({ kind: p.kind, who: who.who, others: who.people.filter((x) => x.id !== who.personId).map((x) => x.name), pack: packMode })}
          maxLength={MAX_QUESTION}
          maxPack={MAX_PACK}
          pack={packMode}
          who={who.who}
        />
      )}
    </div>
  );
}
