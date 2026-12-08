import { Suspense } from "react";
import Link from "next/link";
import { amountText, TRACKED_NAME, type NutrientReport, type TrackedNutrient, type TrackStatus } from "@nutrilens/rules";
import type { FoodTracking, Swap } from "@/server/food-tracking";
import { reviewInput, reviewOn, reviewWeek, type ReviewInput } from "@/server/food-review";
import l from "./log.module.css";
import s from "./ui.module.css";

/**
 * The food log's personal tracking (owner feedback 2026-12-05): warnings against the person's
 * own daily targets, patterns, lower options, and an AI review on request. The warnings and
 * targets are NutriLens's rules (packages/rules/src/targets.ts); the AI only puts them in words.
 */
export function FoodTrackingSection({ tracking, reviewRequested, reviewHref }: { tracking: FoodTracking; reviewRequested: boolean; reviewHref: string }) {
  const { targets, report, swaps } = tracking;
  const flagged = report.nutrients.filter((r) => r.status === "over" || r.status === "near");
  const fine = report.nutrients.filter((r) => r.status === "ok");
  return (
    <section className={s.stack} aria-labelledby="week">
      <h2 id="week" className={s.cardTitle}>
        Your past {report.days} days
      </h2>
      {!targets.applies ? (
        <p className={s.banner}>{targets.note}</p>
      ) : (
        <>
          {flagged.map((r) => (
            <Warning key={r.target.nutrient} r={r} swap={swaps.find((w) => w.nutrient === r.target.nutrient)} />
          ))}
          {flagged.length === 0 && fine.length > 0 && (
            <div className={`${s.status} ${s.good}`}>
              <p className={s.statusKicker}>Against your daily targets</p>
              <p className={s.cardTitle}>Within your targets on every day you logged</p>
              <p className={s.note}>From the packaged foods you logged only: meals you didn&apos;t log aren&apos;t counted.</p>
            </div>
          )}
          {fine.length > 0 && (
            <div className={s.card}>
              <p className={s.cardTitle}>On track</p>
              <ul className={s.evidence}>
                {fine.map((r) => (
                  <li key={r.target.nutrient}>
                    <strong>{cap(TRACKED_NAME[r.target.nutrient])}:</strong> {r.message}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}

      {report.patterns.length > 0 && (
        <div className={s.card}>
          <p className={s.cardTitle}>Your patterns</p>
          <ul className={s.evidence}>
            {report.patterns.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      )}

      {targets.applies && report.count > 0 && reviewOn() && (
        <ReviewSection input={reviewInput(report, targets, swaps)} requested={reviewRequested} href={reviewHref} />
      )}

      {targets.applies && (
        <details className={s.card}>
          <summary className={s.cardTitle}>Your daily targets</summary>
          <ul className={s.evidence}>
            {targets.list.map((t) => (
              <li key={t.nutrient}>
                <strong>
                  {cap(TRACKED_NAME[t.nutrient])}: under {t.nutrient === "energy_kcal" ? `${t.amount.toLocaleString("en-NG")} kcal` : `${t.amount} g`} a day
                </strong>
                {t.personal ? " (set for your health profile)" : ""}. {t.why}
              </li>
            ))}
          </ul>
          <p className={s.note}>
            Your targets change with the health needs in your <Link href="/profile#needs">profile</Link>. Product information, not medical advice: a
            doctor or dietitian can set targets for you.
          </p>
        </details>
      )}
    </section>
  );
}

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

function Warning({ r, swap }: { r: NutrientReport; swap?: Swap }) {
  const over = r.status === "over";
  const name = TRACKED_NAME[r.target.nutrient];
  const main = r.contributors[0];
  return (
    <article className={`${s.status} ${over ? s.bad : s.warn}`} aria-labelledby={`warn-${r.target.nutrient}`}>
      <div>
        <p className={s.statusKicker}>{over ? "Above your daily target" : "Close to your daily target"}</p>
        <h3 id={`warn-${r.target.nutrient}`} className={s.cardTitle}>
          {cap(name)}
          {r.target.personal ? " (target set for your health profile)" : ""}
        </h3>
      </div>
      <p>{r.message}</p>
      {r.tip && (
        <p>
          <strong>{r.tip}</strong>
        </p>
      )}
      {swap && swap.options.length > 0 && (
        <div>
          <p className={s.note}>
            Lower in {name} than {swap.from.productName} ({amountText(r.target.nutrient, swap.from.value)} per {swap.from.per}), and they pass your
            health checks:
          </p>
          <ul className={l.swaps}>
            {swap.options.map((o) => (
              <li key={o.id}>
                <Link className={s.listItem} href={`/result/${encodeURIComponent(o.id)}`}>
                  <span>
                    <span className={s.listTitle}>{o.name}</span>
                    <br />
                    <span className={s.listSub}>
                      {o.brand} · {amountText(r.target.nutrient, o.value)} per {swap.from.per}
                      {o.verified ? "" : " · not yet checked by NutriLens staff"}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      {swap && swap.options.length === 0 && (
        <p className={s.note}>NutriLens has no product in the same category that is clearly lower in {name} and passes your health checks.</p>
      )}
      {main?.scanId && (
        <p className={s.note}>
          <Link href={`/scans/${main.scanId}`}>Open {main.productName}</Link> to see its result and better options.
        </p>
      )}
    </article>
  );
}

function ReviewSection({ input, requested, href }: { input: ReviewInput; requested: boolean; href: string }) {
  return (
    <section id="review" className={s.card} aria-labelledby="review-h">
      <h3 id="review-h" className={s.cardTitle}>
        Your week in plain words
      </h3>
      {requested ? (
        <Suspense fallback={<p className={s.note} role="status">Writing a review of your week…</p>}>
          <ReviewText input={input} />
        </Suspense>
      ) : (
        <>
          <p className={s.note}>Get a short, personal review of your week and what to change, written by AI from the figures on this page.</p>
          <p>
            <Link className={s.btnSecondary} href={href} scroll={false}>
              Review my week
            </Link>
          </p>
          <p className={s.note}>
            Your targets, your totals for the week and the names of the products you logged are sent to our AI provider. A target&apos;s reason can
            name a health need you declared; your name, account and the rest of your profile are not sent. <Link href="/privacy">Privacy</Link>
          </p>
        </>
      )}
    </section>
  );
}

async function ReviewText({ input }: { input: ReviewInput }) {
  const r = await reviewWeek(input);
  if (!r) return <p className={s.note}>A review isn&apos;t available right now. The figures above are complete without it.</p>;
  return (
    <>
      <p>{r.summary}</p>
      {r.tips.length > 0 && (
        <ul>
          {r.tips.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      )}
      <p className={s.note}>
        Written by AI from the figures on this page. The warnings and targets above come from NutriLens&apos;s rules, not from AI. Product
        information, not medical advice.
      </p>
    </>
  );
}

/**
 * "Today so far" under the log panel on a result: right after logging, how today's logged
 * foods stand against the person's targets (only what is over or close is named).
 */
export function TodaySoFar({ items }: { items: { target: { nutrient: TrackedNutrient; amount: number; personal: boolean }; amount: number; lowerBound: boolean; status: TrackStatus }[] }) {
  if (!items.length) return null;
  const over = items.filter((i) => i.status === "over");
  const near = items.filter((i) => i.status === "near");
  const line = (i: (typeof items)[number]) =>
    `${TRACKED_NAME[i.target.nutrient]} ${i.lowerBound ? "at least " : ""}${amountText(i.target.nutrient, i.amount)} (target ${amountText(i.target.nutrient, i.target.amount)}${i.target.personal ? ", set for your health profile" : ""})`;
  return (
    <div role="note" className={`${s.status} ${over.length ? s.bad : near.length ? s.warn : s.good}`}>
      <p className={s.statusKicker}>Today so far, from what you logged</p>
      {over.length > 0 && (
        <p>
          <strong>Above your daily target:</strong> {over.map(line).join("; ")}.
        </p>
      )}
      {near.length > 0 && (
        <p>
          <strong>Close to your daily target:</strong> {near.map(line).join("; ")}.
        </p>
      )}
      {!over.length && !near.length && <p>Within your daily targets so far today.</p>}
      <p className={s.note}>
        <Link href="/insights#week">See your food log</Link> for your week, and lower options.
      </p>
    </div>
  );
}
