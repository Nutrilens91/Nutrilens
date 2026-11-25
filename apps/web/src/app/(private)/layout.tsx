import Link from "next/link";
import { AppNav } from "@/components/app-nav";
import { GuestHistoryMerge } from "@/components/guest-history";
import shell from "@/components/shell.module.css";
import { unreadCount } from "@/server/notifications";
import { requireOnboarded } from "@/server/session";

/**
 * PRIVATE area: everything here is personal.
 * - Requires a session AND finished onboarding (age + consent decision).
 * - Every request is rendered per user and sent `Cache-Control: private, no-store`.
 * - ESLint forbids caching APIs and `revalidate`/`dynamic` exports here (loophole W1).
 */
export default async function PrivateLayout({ children }: { children: React.ReactNode }) {
  const session = await requireOnboarded();
  const unread = await unreadCount(session);
  return (
    <div className={shell.shell}>
      <header className={shell.topbar}>
        <Link href="/home" className={shell.brand}>
          <span className={shell.brandMark} aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="11" cy="11" r="7" />
              <path d="M20 20l-3.5-3.5" />
            </svg>
          </span>
          NutriLens
        </Link>
        {/* One field, so Enter submits it; no button keeps "Search" buttons on each page unambiguous. */}
        <form role="search" aria-label="Quick search" method="get" action="/search" className={shell.topSearch}>
          <label className="visually-hidden" htmlFor="top-q">
            Search the catalogue
          </label>
          <svg className={shell.topSearchIcon} width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-3.5-3.5" />
          </svg>
          <input id="top-q" name="q" type="search" className={shell.topSearchInput} placeholder="Search foods, drinks or brands…" maxLength={80} autoComplete="off" />
        </form>
        <div className={shell.topActions}>
          <Link href="/scan" className={shell.topScan}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2M8 8v8M12 8v8M16 8v8" />
            </svg>
            New scan
          </Link>
          <Link href="/notifications" className={shell.iconLink} aria-label={unread ? `Notifications, ${unread} new` : "Notifications"}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0" />
            </svg>
            {unread > 0 && (
              <span className={shell.badge} aria-hidden="true">
                {unread > 99 ? "99+" : unread}
              </span>
            )}
          </Link>
          {/* Sign out from any page. The service worker clears saved offline results first (sw-register). */}
          <form method="post" action="/api/auth/sign-out" className={shell.signOutForm}>
            <button type="submit" className={shell.signOut} aria-label="Sign out">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
              </svg>
              <span className={shell.signOutText}>Sign out</span>
            </button>
          </form>
        </div>
      </header>
      <AppNav role={session.role} />
      <GuestHistoryMerge />
      <main id="main" className={shell.main} tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}
