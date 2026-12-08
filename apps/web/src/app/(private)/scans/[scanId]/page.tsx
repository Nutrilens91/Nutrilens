import { randomUUID } from "node:crypto";
import { portionFor, wantsBetterOption } from "@nutrilens/rules";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import f from "@/components/forms.module.css";
import { LogEntries } from "@/components/log-entries";
import { LogForm } from "@/components/log-form";
import r from "@/components/result.module.css";
import { ExplainSection } from "@/components/ai-explanation";
import { ResultView } from "@/components/result-view";
import { SaveButton } from "@/components/save-button";
import s from "@/components/ui.module.css";
import { formatDay, formatWhen, logError, logNotice } from "@/lib/log-messages";
import { TodaySoFar } from "@/components/food-tracking";
import { getMyNeeds, getMyScan, isSaved, listLogsForScan, myRecConsent, toLocalInput } from "@/server/dal";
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
  const self = `/scans/${scan.id}`;
  const [saved, entries, rules, recOptIn, needs, recent] = await Promise.all([
    isSaved(session, p.id),
    listLogsForScan(session, scan.id),
    getActiveRules(),
    myRecConsent(session),
    getMyNeeds(session),
    // Today's entries (Nigerian time) for "Today so far"; 36 h covers today whatever the hour.
    logsFromLastHours(session, 36),
  ]);
  const notEaten = sp.log === "no";
  // "Log what I ate" on a live result lands here with the log panel open (?log=open).
  const askedToLog = sp.log === "open";
  const notice = logNotice(sp.m);
  const error = logError(sp.e);
  const now = new Date();

  // Drinks and water are "had", not "eaten" (fix list 2026-11-28).
  const drink = p.kind === "drink";
  const notSuitable = scan.snapshot.assessment.status === "not_suitable";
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
          <p className={s.note}>{`You logged this ${entries.length === 1 ? "once" : `${entries.length} times`} from this scan.`}</p>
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
          clientId={randomUUID()}
          product={{ kind: p.kind, packSize: p.packSize, nutr: p.nutr, name: p.name, categoryId: p.categoryId, categoryName: p.categoryName, portion: portionFor(p) }}
          maxTime={toLocalInput(new Date(now.getTime() + 60_000))}
          minTime={toLocalInput(new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000))}
          notEatenHref={`${self}?log=no#log`}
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
      {changed.length > 0 && (
        <div className={s.banner} role="note">
          <p>
            This result is from {formatDay(scan.createdAt)}. Since then, {changed.join(", and ")}.
          </p>
          {recheck}
        </div>
      )}
      <ResultView
        snap={scan.snapshot}
        live={false}
        rules={rules}
        // Only for someone who opted in to recommendation events: the scan is the impression.
        impressionId={recOptIn ? scan.id : undefined}
        explain={
          <ExplainSection
            input={explainInput(p, scan.snapshot.assessment, scan.snapshot.generalScore)}
            requested={sp.explain === "1"}
            href={`${self}?explain=1#explain`}
          />
        }
        // Logging is always straight under the verdict, whatever the verdict: what someone ate
        // belongs in their record (owner, 2026-12-05; before, a Not suitable product's log sat at
        // the very end). When this isn't a good fit it is one tap away, so the better options stay
        // in view; it opens by itself once there is something in it.
        afterStatus={
          wantsBetterOption(scan.snapshot.assessment) || notSuitable ? (
            <details id="log-fold" className={`${r.fold} ${r.logFold}`} open={logOpen}>
              <summary>{notSuitable ? (drink ? "Had it anyway? Log it" : "Ate it anyway? Log it") : drink ? "I had this: log it" : "I ate this: log it"}</summary>
              {logPanel}
            </details>
          ) : (
            logPanel
          )
        }
        actions={scan.removed ? undefined : <SaveButton productId={p.id} saved={saved} next={self} />}
      />
      {changed.length === 0 && recheck}
      {/* F2: staff shortcuts (a removed product is restored from Admin → Removed products). */}
      {!scan.removed && (session.role === "admin" || session.role === "reviewer") && <StaffProductLinks productId={p.id} />}
    </div>
  );
}
