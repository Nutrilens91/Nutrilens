import type { Metadata } from "next";
import Link from "next/link";
import { isPersonal } from "@nutrilens/rules";
import f from "@/components/forms.module.css";
import s from "@/components/ui.module.css";
import l from "@/components/log.module.css";
import { WeekChart } from "@/components/week-chart";
import { SignOutConfirm } from "@/components/sign-out-confirm";
import { formatDay } from "@/lib/log-messages";
import { needsChips } from "@/lib/needs-view";
import { amountText, TRACKED_NAME } from "@nutrilens/rules";
import { getMyNeeds, listMyLogs, listMyScans } from "@/server/dal";
import { logsFromLastHours, weekReport } from "@/server/food-tracking";
import { unreadCount } from "@/server/notifications";
import { requireOnboarded } from "@/server/session";
import h from "./home.module.css";

export const metadata: Metadata = { title: "Home" };

const METHOD_TEXT: Record<string, string> = {
  scan: "scanned",
  photo: "from a photo",
  manual: "barcode typed",
  search: "from search",
  recheck: "re-checked",
  guest_merge: "viewed as guest",
  view: "viewed",
};

export default async function HomePage() {
  const session = await requireOnboarded();
  const [needs, scans, unread, logs, week] = await Promise.all([
    getMyNeeds(session),
    listMyScans(session, 8),
    unreadCount(session),
    listMyLogs(session, { since: new Date(0), limit: 1 }),
    logsFromLastHours(session, 7 * 24),
  ]);
  // Over a daily target this week (food tracking, owner feedback 2026-12-05): said on Home too.
  const weekly = week.length ? weekReport(week, needs) : null;
  const overThisWeek = weekly ? weekly.nutrients.filter((r) => r.status === "over") : [];
  const personal = isPersonal(needs);
  const chips = needsChips(needs);
  // Getting started (owner feedback 2026-12-05: the journey didn't guide people): the three
  // steps that make NutriLens useful, shown until each is done.
  const latest = scans[0];
  // One row a product, its latest result: checking the same thing twice filled Recent with
  // repeats, the older ones marked "since changed". History still lists every check.
  const recentScans = scans.filter((sc, i) => scans.findIndex((x) => x.productId === sc.productId) === i);
  const steps = [
    {
      done: chips.length > 0,
      href: "/profile#needs",
      title: "Add your health needs",
      text: "Allergies, conditions and foods you avoid, so every result is checked for you.",
    },
    {
      done: scans.length > 0,
      href: "/scan",
      title: "Check a product",
      text: "Scan a barcode or search by name to see if it suits you, and why.",
    },
    {
      done: logs.length > 0,
      href: latest ? `/scans/${latest.id}?log=open#log` : "/insights",
      title: "Log what you eat",
      text: latest
        ? `Ate ${latest.name}? Log it to see your sugar, salt and calories add up.`
        : 'On a result, tap "I ate this: log it" to track your sugar, salt and calories.',
    },
  ];
  const todo = steps.filter((st) => !st.done).length;

  return (
    <div className={s.page}>
      {/* One place to start: search or scan. (The greeting line went: the question is the heading.) */}
      <section className={h.find} aria-labelledby="find">
        <h1 id="find" className={s.h1}>
          What are you buying?
        </h1>
        <div className={s.card}>
          <div className={h.findRow}>
            <form role="search" method="get" action="/search" className={s.searchRow}>
              <label className="visually-hidden" htmlFor="home-q">
                Search products
              </label>
              <input id="home-q" name="q" type="search" className={f.input} placeholder="Name, brand or barcode" maxLength={80} />
              <button className={s.btnSecondary} type="submit">
                Search
              </button>
            </form>
            <Link className={s.btn} href="/scan">
              <svg
                className={h.scanIcon}
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M8 9v6M12 9v6M16 9v6" />
              </svg>
              Scan a barcode
            </Link>
          </div>
          <p className={s.note}>
            No barcode, or not in the catalogue? <Link href="/scan/label">Check it from a photo of the label</Link> or <Link href="/submit">Add a product</Link>
          </p>
        </div>
      </section>

      {/* Logging, one tap from Home (tester feedback 2026-12-23: the button for logging food was
          hard to find). Before the first check, "Getting started" below says the same. */}
      {scans.length > 0 && (
        <Link href="/insights#how-log" className={s.listItem}>
          <span>
            <span className={s.listTitle}>Ate or drank something?</span>
            <br />
            <span className={s.listSub}>Log it to see your sugar, salt and calories for today.</span>
          </span>
          <span className={l.logIt}>Log it</span>
        </Link>
      )}

      {overThisWeek.length > 0 && (
        <section className={`${s.status} ${s.bad}`} aria-labelledby="week-warn">
          <p className={s.statusKicker}>From your food log, past 7 days</p>
          <h2 id="week-warn" className={s.cardTitle}>
            Above your daily target: {overThisWeek.map((r) => TRACKED_NAME[r.target.nutrient]).join(", ")}
          </h2>
          {/* The same day-by-day chart as the food log, small (owner feedback 2026-12-24). Two at
              most, so Recent stays near the top on a phone: the heading names them all. */}
          <ul className={l.weekGrid}>
            {overThisWeek.slice(0, 2).map((r) => (
              <li key={r.target.nutrient}>
                <p>
                  <strong>{TRACKED_NAME[r.target.nutrient].charAt(0).toUpperCase() + TRACKED_NAME[r.target.nutrient].slice(1)}:</strong>{" "}
                  {`${r.lowerBound ? "at least" : "about"} ${amountText(r.target.nutrient, r.total ?? 0)} in the past 7 days. `}
                  {`${r.overDays.length === 1 ? "1 day" : `${r.overDays.length} days`} over your target of ${amountText(r.target.nutrient, r.target.amount)} a day`}
                  {r.contributors[0] ? `, mostly from ${r.contributors[0].productName}` : ""}.
                </p>
                <WeekChart report={r} dayKeys={weekly!.dayKeys} compact />
              </li>
            ))}
          </ul>
          <p>
            <Link href="/insights#week">{overThisWeek.length > 2 ? "See all of them, and what to change" : "See what to change"}</Link>
          </p>
        </section>
      )}

      {todo > 0 && (
        <section className={s.card} aria-labelledby="start">
          <div className={h.cardHead}>
            <h2 id="start" className={s.cardTitle}>
              Getting started
            </h2>
            <span className={s.note}>{`${steps.length - todo} of ${steps.length} done`}</span>
          </div>
          <ol className={s.steps}>
            {steps.map((st) => (
              <li key={st.title}>
                {st.done ? (
                  <span className={s.stepDone}>
                    {st.title} <span className="visually-hidden">(done)</span>
                  </span>
                ) : (
                  <>
                    <Link href={st.href}>
                      <strong>{st.title}</strong>
                    </Link>
                    <br />
                    <span className={s.note}>{st.text}</span>
                  </>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}

      {!personal && (
        <p className={s.banner}>
          You&apos;re seeing general ratings. <Link href="/profile">Add your health needs</Link> to personalise them.
        </p>
      )}

      <div className={s.split}>
        <div className={s.splitMain}>
          <section className={s.stack} aria-labelledby="recent">
            <div className={s.sectionHead}>
              <h2 id="recent" className={s.cardTitle}>
                Recent
              </h2>
              {scans.length > 0 && (
                <Link className={s.note} href="/history">
                  See all history
                </Link>
              )}
            </div>
            {scans.length === 0 && (
              <div className={s.card}>
                <p className={s.lead}>Products you scan or pick from search appear here, with the result as it was.</p>
              </div>
            )}
            {scans.length > 0 && (
              <ul className={s.cardGrid}>
                {recentScans.map((sc) => (
                  <li key={sc.id}>
                    <Link href={`/scans/${sc.id}`} className={s.listItem}>
                      <span>
                        <span className={s.listTitle}>{sc.name}</span>
                        <br />
                        <span className={s.listSub}>
                          {sc.createdAt.toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" })} · {METHOD_TEXT[sc.method] ?? sc.method}
                        </span>
                      </span>
                      {sc.label && (
                        <span className={h.verdict}>
                          {sc.label}
                          {/* Dated when it may differ from today's result (fix plan P4-01). */}
                          {sc.outdated ? ` on ${formatDay(sc.createdAt)} (since changed)` : ""}
                        </span>
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <aside className={s.splitAside} aria-label="Your profile">
          <section className={s.card} aria-labelledby="needs-card">
            <div className={h.cardHead}>
              <h2 id="needs-card" className={s.cardTitle}>
                Your health needs
              </h2>
              {chips.length > 0 && <Link href="/profile#needs">Edit</Link>}
            </div>
            {/* Which needs are saved, at a glance (UX audit 2026-11-28). */}
            {chips.length > 0 ? (
              <>
                <p className={s.note}>Every result is checked against:</p>
                <ul className={s.needChips} aria-label="Saved health needs">
                  {chips.map((c) => (
                    <li key={c} className={s.needChip}>
                      {c}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <>
                <p className={s.note}>No health needs saved yet. Add allergies and conditions so every result is checked for you.</p>
                <Link className={s.btnSecondary} href="/profile#needs">
                  Add health needs
                </Link>
              </>
            )}
          </section>
          <Link href="/insights" className={s.listItem}>
            <span className={s.listTitle}>Food log</span>
            <span className={s.listSub}>{logs.length ? "See your totals" : "Nothing logged yet"}</span>
          </Link>
          {/* No aria-label: the visible text ("Notifications · 3 new") is the accessible name (WCAG 2.5.3). */}
          <Link href="/notifications" className={s.listItem}>
            <span className={s.listTitle}>Notifications</span>
            <span className={s.listSub}>{unread ? `${unread} new` : "None new"}</span>
          </Link>
          {/* Sign out on Home too (owner request 2026-12-09), still behind its confirmation step. */}
          <SignOutConfirm />
        </aside>
      </div>
    </div>
  );
}
