import type { Metadata } from "next";
import Link from "next/link";
import f from "@/components/forms.module.css";
import { LogEntries } from "@/components/log-entries";
import l from "@/components/log.module.css";
import s from "@/components/ui.module.css";
import { formatNutrient } from "@/lib/intake-view";
import { logError, logNotice } from "@/lib/log-messages";
import { getMyNeeds, listMyLogs, totalsFor, type LogTotals } from "@/server/dal";
import { requireOnboarded } from "@/server/session";

export const metadata: Metadata = { title: "Insights", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * Insights (F14): 7- and 30-day totals from the consumption log. Totals are lower bounds
 * ("at least") when any entry is missing a value. No trend chart yet (v1.1).
 */
export default async function InsightsPage({ searchParams }: Props) {
  const session = await requireOnboarded();
  const sp = await searchParams;
  const [entries, needs] = await Promise.all([listMyLogs(session), getMyNeeds(session)]);
  // Carbohydrate for the profiles that count it (Retest 1 N7).
  const withCarbs = needs.conditions.some((c) => c === "diabetes" || c === "diabetes_t1" || c === "prediabetes" || c === "low_carb");
  const now = new Date();
  const week = totalsFor(entries, 7, now);
  const month = totalsFor(entries, 30, now);
  const notice = logNotice(sp.m);
  const error = logError(sp.e);

  return (
    <div className={s.page}>
      <div className={s.stack}>
        <h1 className={s.h1}>Insights</h1>
        <p className={s.lead}>
          {withCarbs ? "Carbohydrate, sugar" : "Sugar"}, salt and calories from the packaged foods you logged only. Meals you didn&apos;t
          log aren&apos;t counted.
        </p>
      </div>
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
          <p className={s.lead}>On a result, tap &quot;Eaten&quot; and choose how much. Your totals for the last 7 and 30 days show up here.</p>
          <Link className={s.btn} href="/history">
            Open your history
          </Link>
        </div>
      ) : (
        <>
          <div className={l.totals}>
            <Totals t={week} title="Last 7 days" carbs={withCarbs} />
            <Totals t={month} title="Last 30 days" carbs={withCarbs} />
          </div>
          {(week.sugars.lowerBound || week.salt.lowerBound || week.kcal.lowerBound || month.sugars.lowerBound || month.salt.lowerBound || month.kcal.lowerBound) && (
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

function Totals({ t, title, carbs }: { t: LogTotals; title: string; carbs?: boolean }) {
  const rows: [string, LogTotals["sugars"], "g" | "kcal"][] = [
    ...(carbs ? ([["Carbohydrate", t.carbs, "g"]] as [string, LogTotals["sugars"], "g"][]) : []),
    ["Sugar", t.sugars, "g"],
    ["Salt", t.salt, "g"],
    ["Calories", t.kcal, "kcal"],
  ];
  return (
    <section className={s.card} aria-label={title}>
      <p className={s.cardTitle}>{title}</p>
      <p className={s.note}>
        {t.count === 0 ? "Nothing logged" : t.count === 1 ? "1 entry" : `${t.count} entries`}
      </p>
      <dl className={s.rows}>
        {rows.map(([name, v, unit]) => (
          <div key={name} className={s.row}>
            <dt>{name}</dt>
            <dd>
              {/* No value at all isn't "at least 0 g" (Retest 2 N7). */}
              {t.count === 0 ? "—" : v.total === null ? "Not on the labels" : formatNutrient(v.total, unit, v.lowerBound)}
              <span className={s.note}>
                {t.count === 0 || v.perDay === null ? "" : ` · ${formatNutrient(v.perDay, unit, v.lowerBound)} a day`}
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
