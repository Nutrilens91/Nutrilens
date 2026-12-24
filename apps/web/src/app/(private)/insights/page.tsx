import type { Metadata } from "next";
import Link from "next/link";
import { FoodTrackingSection } from "@/components/food-tracking";
import f from "@/components/forms.module.css";
import { LogEntries } from "@/components/log-entries";
import l from "@/components/log.module.css";
import s from "@/components/ui.module.css";
import { formatNutrient, MIN_DAYS_FOR_AVERAGE, summariseIntake, type IntakeNutrientSummary, type IntakeSummary } from "@/lib/intake-view";
import { logError, logNotice } from "@/lib/log-messages";
import { PersonSwitch } from "@/components/person-switch";
import { listMyLogs, listMyScans, needsOf } from "@/server/dal";
import { foodTracking } from "@/server/food-tracking";
import { requireOnboarded } from "@/server/session";

export const metadata: Metadata = { title: "Food log", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * Food log (F14, was Insights): first what the past week says against the person's own daily
 * targets, with warnings, patterns and lower options (food tracking, owner feedback
 * 2026-12-05); then 7- and 30-day totals, which are lower bounds ("at least") when any entry
 * is missing a value; then the entries. No trend chart yet (v1.1).
 */
export default async function InsightsPage({ searchParams }: Props) {
  const session = await requireOnboarded();
  const sp = await searchParams;
  // "Who is this for?": the account holder's log, or that of one of the people they shop for (?for=).
  const who = await needsOf(session, typeof sp.for === "string" ? sp.for : null);
  const needs = who.needs;
  const [entries, scans] = await Promise.all([listMyLogs(session, { owner: who.personId }), listMyScans(session, 12)]);
  // The last few different products checked, each one tap from its log form.
  const recent = scans.filter((sc, i) => !sc.removed && scans.findIndex((x) => x.productId === sc.productId) === i).slice(0, 4);
  // Carbohydrate for the profiles that count it (Retest 1 N7).
  const withCarbs = needs.conditions.some((c) => c === "diabetes" || c === "diabetes_t1" || c === "prediabetes" || c === "low_carb");
  const now = new Date();
  const week = summariseIntake(entries, 7, now);
  const month = summariseIntake(entries, 30, now);
  const tracking = entries.length ? await foodTracking(entries, needs, { now }) : null;
  const notice = logNotice(sp.m);
  const error = logError(sp.e);

  return (
    <div className={s.page}>
      <div className={s.stack}>
        <h1 className={s.h1}>{who.who ? `${who.who}'s food log` : "Food log"}</h1>
        <p className={s.lead}>
          {who.who
            ? `What was logged for ${who.who}, checked against their own daily targets. Only packaged foods you log are counted.`
            : "What you ate and drank, checked against your daily targets for salt, sugar, fat and calories. Only packaged foods you log are counted."}
        </p>
        <PersonSwitch base="/insights" people={who.people} current={who.personId} />
      </div>
      {/* How to add to it, always in view (owner feedback 2026-12-05: logging was hard to find):
          the steps while the log is empty, then just the two ways in, so the totals stay on top. */}
      <section className={s.card} aria-labelledby="how-log">
        <h2 id="how-log" className={s.cardTitle}>
          {entries.length ? "Log something else" : "Log something you ate"}
        </h2>
        {/* Straight to the log form of something already checked: no hunting through a result
            for the button (tester feedback 2026-12-23). */}
        {recent.length > 0 && (
          <>
            <p className={s.note}>Tap a product you checked recently to say how much you had:</p>
            <ul className={s.cardGrid}>
              {recent.map((sc) => (
                <li key={sc.id}>
                  <Link href={`/scans/${sc.id}?log=open${who.personId ? `&for=${who.personId}` : ""}#log`} className={s.listItem}>
                    <span>
                      <span className={s.listTitle}>{sc.name}</span>
                      {sc.brand && (
                        <>
                          <br />
                          <span className={s.listSub}>{sc.brand}</span>
                        </>
                      )}
                    </span>
                    <span className={l.logIt}>Log it</span>
                  </Link>
                </li>
              ))}
            </ul>
            <p className={s.note}>Something else?</p>
          </>
        )}
        {entries.length === 0 && recent.length === 0 && (
          <ol className={s.steps}>
            <li>Scan the barcode, or find the product in search.</li>
            <li>
              On its result, tap <strong>I ate this: log it</strong>.
            </li>
            <li>
              Choose how much, then tap <strong>Add to my food log</strong>.
            </li>
          </ol>
        )}
        <div className={s.row3}>
          <Link className={recent.length ? s.btnSecondary : s.btn} href="/scan">
            Scan a product
          </Link>
          <Link className={s.btnSecondary} href="/search">
            Search by name
          </Link>
          {recent.length > 0 && (
            <Link className={s.btnSecondary} href="/history">
              All my history
            </Link>
          )}
        </div>
      </section>
      {notice && (
        <p role="status" className={f.success}>
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className={f.error}>
          {error}
        </p>
      )}

      {entries.length === 0 ? (
        <div className={s.card}>
          <p className={s.cardTitle}>Nothing logged yet</p>
          <p className={s.lead}>Once you log something, your totals for the last 7 and 30 days show up here.</p>
        </div>
      ) : (
        <>
          {tracking && <FoodTrackingSection tracking={tracking} reviewRequested={sp.review === "1"} reviewHref="/insights?review=1#review" />}
          <h2 className={s.cardTitle}>Totals</h2>
          <div className={l.totals}>
            <Totals t={week} title="Last 7 days" carbs={withCarbs} />
            <Totals t={month} title="Last 30 days" carbs={withCarbs} />
          </div>
          {[week, month].some((t) => t.sugars.lowerBound || t.salt.lowerBound || t.kcal.lowerBound || t.fat.lowerBound || t.saturates.lowerBound) && (
            <p className={s.note}>
              &quot;At least&quot;: some products you logged don&apos;t list every value on the label, so the real total is probably higher.
            </p>
          )}
          <p className={s.note}>Estimates from pack labels. Product information, not medical advice.</p>

          <section className={s.stack} aria-labelledby="entries">
            <h2 id="entries" className={s.cardTitle}>
              What you logged (last 30 days)
            </h2>
            <LogEntries entries={entries} showProduct next="/insights" />
          </section>
        </>
      )}

      <p className={s.note}>
        <a href="/api/me/log.csv" download>
          Download your log (CSV)
        </a>
      </p>
    </div>
  );
}

/**
 * Totals first. A daily average only once at least MIN_DAYS_FOR_AVERAGE different days are
 * logged, and over those days (UX audit 2026-11-28: one day's entry divided by 7 and 30 read
 * as "0 g a day").
 */
function Totals({ t, title, carbs }: { t: IntakeSummary; title: string; carbs?: boolean }) {
  const rows: [string, IntakeNutrientSummary, "g" | "kcal"][] = [
    ...(carbs ? ([["Carbohydrate", t.carbs, "g"]] as [string, IntakeNutrientSummary, "g"][]) : []),
    ["Sugar", t.sugars, "g"],
    ["Salt", t.salt, "g"],
    ["Fat", t.fat, "g"],
    ["Saturated fat", t.saturates, "g"],
    ["Calories", t.kcal, "kcal"],
  ];
  const days = t.daysLogged === 1 ? "1 day" : `${t.daysLogged} days`;
  return (
    <section className={s.card} aria-label={title}>
      <p className={s.cardTitle}>{title}</p>
      <p className={s.note}>{t.count === 0 ? "Nothing logged" : `${t.count === 1 ? "1 entry" : `${t.count} entries`} on ${days}`}</p>
      <dl className={s.rows}>
        {rows.map(([name, v, unit]) => (
          <div key={name} className={s.row}>
            <dt>{name}</dt>
            <dd>
              {/* No value at all isn't "at least 0 g" (Retest 2 N7). */}
              {t.count === 0 ? "—" : v.total === null ? "Not on the labels" : `${formatNutrient(v.total, unit, v.lowerBound)} in total`}
              {t.averages && v.perDay !== null && <span className={s.note}>{` · about ${formatNutrient(v.perDay, unit, v.lowerBound)} a day`}</span>}
            </dd>
          </div>
        ))}
      </dl>
      {t.count > 0 && (
        <p className={s.note}>
          {t.averages
            ? `Daily figures are averages over the ${days} you logged, not the whole ${t.days} days.`
            : `Daily averages appear once you've logged on at least ${MIN_DAYS_FOR_AVERAGE} different days in this period (so far: ${days}).`}
        </p>
      )}
    </section>
  );
}
