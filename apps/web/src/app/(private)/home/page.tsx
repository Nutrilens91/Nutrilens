import type { Metadata } from "next";
import Link from "next/link";
import { isPersonal } from "@nutrilens/rules";
import f from "@/components/forms.module.css";
import s from "@/components/ui.module.css";
import { formatDay } from "@/lib/log-messages";
import { getMyNeeds, listMyScans } from "@/server/dal";
import { unreadCount } from "@/server/notifications";
import { requireOnboarded } from "@/server/session";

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
  const [needs, scans, unread] = await Promise.all([getMyNeeds(session), listMyScans(session, 8), unreadCount(session)]);
  const personal = isPersonal(needs);

  return (
    <div className={s.page}>
      <div className={s.pageHead}>
        <div className={s.pageHeadText}>
          <p className={s.kicker}>Welcome back</p>
          <h1 className={s.h1}>What are you buying?</h1>
        </div>
        <div className={s.pageActions}>
          <Link className={s.btn} href="/scan">
            Scan a barcode
          </Link>
        </div>
      </div>

      {!personal && (
        <p className={s.banner}>
          You&apos;re seeing general ratings. <Link href="/profile">Add your health needs</Link> to personalise them.
        </p>
      )}

      <div className={s.split}>
        <div className={s.splitMain}>
          <section className={s.card} aria-labelledby="find">
            <h2 id="find" className={s.cardTitle}>
              Find a product
            </h2>
            <p className={s.note}>Search the catalogue by product name, brand or barcode number, or scan the barcode on the pack.</p>
            <form role="search" method="get" action="/search" className={s.searchRow}>
              <label className="visually-hidden" htmlFor="home-q">
                Search products
              </label>
              <input id="home-q" name="q" type="search" className={f.input} placeholder="Name, brand or barcode" maxLength={80} />
              <button className={s.btn} type="submit">
                Search
              </button>
            </form>
          </section>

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
                {scans.map((sc) => (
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
                        <span className={s.listSub}>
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

        <aside className={s.splitAside} aria-label="Shortcuts">
          {/* No aria-label: the visible text ("Notifications · 3 new") is the accessible name (WCAG 2.5.3). */}
          <Link href="/notifications" className={s.listItem}>
            <span className={s.listTitle}>Notifications</span>
            <span className={s.listSub}>{unread ? `${unread} new` : "None new"}</span>
          </Link>
          <section className={s.card} aria-labelledby="needs-card">
            <h2 id="needs-card" className={s.cardTitle}>
              Your health needs
            </h2>
            <p className={s.note}>
              {personal
                ? "Results are checked against the needs and allergies in your profile."
                : "Add allergies and conditions so every result is checked for you."}
            </p>
            <Link className={s.btnSecondary} href="/profile">
              {personal ? "Review needs" : "Add health needs"}
            </Link>
          </section>
          <section className={s.card} aria-labelledby="more-card">
            <h2 id="more-card" className={s.cardTitle}>
              More
            </h2>
            <div className={s.row3}>
              <Link className={s.btnSecondary} href="/insights">
                Insights
              </Link>
              <Link className={s.btnSecondary} href="/submit">
                Add a product
              </Link>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
