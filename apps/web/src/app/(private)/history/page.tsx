import type { Metadata } from "next";
import Link from "next/link";
import l from "@/components/log.module.css";
import { SaveButton } from "@/components/save-button";
import s from "@/components/ui.module.css";
import { defaultHistoryTab, historyTabParam } from "@/lib/history-tabs";
import { formatDay, formatWhen } from "@/lib/log-messages";
import { listMySaved, listMyScansPage } from "@/server/dal";
import { requireOnboarded } from "@/server/session";

export const metadata: Metadata = { title: "History", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const METHOD_TEXT: Record<string, string> = {
  scan: "scanned",
  photo: "from a photo",
  manual: "barcode typed",
  search: "from search",
  recheck: "re-checked",
  guest_merge: "viewed as guest",
  view: "viewed",
};

const PAGE_SIZE = 20;

/**
 * History and saved (F15). Each past result opens as it was (stored snapshot, B1); opening it
 * never creates a new scan. Pages are cursor-based, so new scans don't shift what you see.
 */
export default async function HistoryPage({ searchParams }: Props) {
  const session = await requireOnboarded();
  const sp = await searchParams;
  // Scans (barcodes) and products opened from search are kept apart (fix plan P4-04).
  // Without a chosen tab, open the first one that has something in it (UX audit 2026-11-28:
  // people who only search landed on an empty Scans tab).
  // An older-page link from before tabs were explicit ("/history?before=…") was the Scans tab.
  const asked = historyTabParam(sp.tab) ?? (typeof sp.before === "string" ? "scans" : null);
  const tab =
    asked ??
    defaultHistoryTab(
      await Promise.all([
        listMyScansPage(session, { limit: 1, kind: "scans" }).then((r) => r.items.length > 0),
        listMyScansPage(session, { limit: 1, kind: "views" }).then((r) => r.items.length > 0),
        listMySaved(session).then((r) => r.length > 0),
      ]).then(([scans, viewed, saved]) => ({ scans, viewed, saved })),
    );
  const before = typeof sp.before === "string" ? sp.before : undefined;

  return (
    <div className={s.page}>
      <div className={s.pageHead}>
        <div className={s.pageHeadText}>
          <h1 className={s.h1}>History</h1>
          <p className={s.lead}>Everything you scanned, opened or saved, each with the result as it was.</p>
        </div>
      </div>
      <nav className={l.tabs} aria-label="History sections">
        <Link href="/history?tab=scans" className={tab === "scans" ? l.tabActive : l.tab} aria-current={tab === "scans" ? "page" : undefined}>
          Scans
        </Link>
        <Link href="/history?tab=viewed" className={tab === "viewed" ? l.tabActive : l.tab} aria-current={tab === "viewed" ? "page" : undefined}>
          Viewed
        </Link>
        <Link href="/history?tab=saved" className={tab === "saved" ? l.tabActive : l.tab} aria-current={tab === "saved" ? "page" : undefined}>
          Saved
        </Link>
      </nav>
      {tab === "saved" ? <Saved session={session} /> : <Scans session={session} before={before} kind={tab === "viewed" ? "views" : "scans"} />}
    </div>
  );
}

type S = Awaited<ReturnType<typeof requireOnboarded>>;

async function Scans({ session, before, kind }: { session: S; before?: string; kind: "scans" | "views" }) {
  const { items, next } = await listMyScansPage(session, { limit: PAGE_SIZE, before, kind });
  const base = kind === "views" ? "/history?tab=viewed" : "/history?tab=scans";
  const more = (cursor: string) => `${base}${base.includes("?") ? "&" : "?"}before=${encodeURIComponent(cursor)}`;
  if (!items.length) {
    return before ? (
      <p className={s.lead}>
        Nothing older. <Link href={base}>Back to the newest</Link>
      </p>
    ) : kind === "views" ? (
      <div className={s.card}>
        <p className={s.cardTitle}>Nothing viewed yet</p>
        <p className={s.lead}>Products you open from search, or viewed before you signed up, appear here with the result as it was.</p>
        <Link className={s.btn} href="/search">
          Search products
        </Link>
      </div>
    ) : (
      <div className={s.card}>
        <p className={s.cardTitle}>No scans yet</p>
        <p className={s.lead}>Barcodes you scan or type appear here, each with the result as it was at the time.</p>
        <Link className={s.btn} href="/scan">
          Scan a barcode
        </Link>
      </div>
    );
  }
  return (
    <section className={s.stack} aria-label="Your scans">
      <p className={s.note}>Each result opens as it was when you checked it. Use &quot;Re-check&quot; on a result to see it with today&apos;s data.</p>
      <div className={s.cardGrid}>
      {items.map((sc) => (
        <Link key={sc.id} href={`/scans/${sc.id}`} className={s.listItemStack}>
          <span>
            <span className={s.listTitle}>{sc.name}</span>
            <br />
            <span className={s.listSub}>
              {sc.brand ? `${sc.brand} · ` : ""}
              {formatWhen(sc.createdAt)} · {METHOD_TEXT[sc.method] ?? sc.method}
            </span>
          </span>
          {sc.removed ? (
            <span className={s.listVerdict}>
              <strong>No longer in NutriLens</strong>
              {sc.label ? ` · was ${sc.label} on ${formatDay(sc.createdAt)}` : ""}
            </span>
          ) : (
            sc.label && <ResultLabel label={sc.label} outdated={sc.outdated} at={sc.createdAt} />
          )}
        </Link>
      ))}
      </div>
      <div className={s.row3}>
        {before && (
          <Link className={s.btnSecondary} href={base}>
            Newest
          </Link>
        )}
        {next && (
          <Link className={s.btnSecondary} href={more(next)}>
            Older
          </Link>
        )}
      </div>
    </section>
  );
}

/**
 * The stored result, dated. When the profile or rules changed since, say so: opening the product
 * today can give a different score (fix plan P4-01).
 */
function ResultLabel({ label, outdated, at }: { label: string; outdated: boolean; at: Date }) {
  return (
    <span className={s.listVerdict}>
      {label}
      {outdated ? ` on ${formatDay(at)} (your profile or the rules changed since)` : ""}
    </span>
  );
}

async function Saved({ session }: { session: S }) {
  const items = await listMySaved(session);
  if (!items.length) {
    return (
      <div className={s.card}>
        <p className={s.cardTitle}>Nothing saved yet</p>
        <p className={s.lead}>Tap &quot;Save product&quot; on a result to keep it here for your next shop.</p>
      </div>
    );
  }
  return (
    <section className={s.cardGrid} aria-label="Saved products">
      {items.map((x) => (
        <div key={x.productId} className={s.card}>
          {x.listed ? (
            <Link href={`/result/${x.productId}`} className={s.listTitle}>
              {x.name}
            </Link>
          ) : (
            <span className={s.listTitle}>{x.name}</span>
          )}
          <span className={s.listSub}>
            {x.brand ? `${x.brand} · ` : ""}Saved {formatDay(x.savedAt)}
          </span>
          <div className={s.row3}>
            {x.lastScanId && (
              <Link className={s.note} href={`/scans/${x.lastScanId}`}>
                Your last result
              </Link>
            )}
            <SaveButton productId={x.productId} saved next="/history?tab=saved" />
          </div>
        </div>
      ))}
    </section>
  );
}
