import Link from "next/link";
import shell from "./shell.module.css";

/**
 * The signed-in top bar: brand, quick search, New scan and Notifications. Used by the private
 * layout and, in the browser, by public pages a signed-in person opens (SignedInFrame). It reads
 * nothing about the person itself: the private layout passes the unread count.
 *
 * Sign out was taken out of the bar after the UX audit of 2026-11-28 (one tap next to
 * Notifications signed you out). It is back as the second step of an Account menu, and still on
 * Home and the profile page behind their confirmation.
 */
export function AppHeader({ unread }: { unread?: number }) {
  const n = unread ?? 0;
  return (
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
        <input id="top-q" name="q" type="search" className={shell.topSearchInput} placeholder="Name, brand or barcode" maxLength={80} autoComplete="off" />
      </form>
      <div className={shell.topActions}>
        <Link href="/scan" className={shell.topScan}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2M8 8v8M12 8v8M16 8v8" />
          </svg>
          New scan
        </Link>
        <Link href="/notifications" className={shell.iconLink} aria-label={n ? `Notifications, ${n} new` : "Notifications"}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0" />
          </svg>
          {n > 0 && (
            <span className={shell.badge} aria-hidden="true">
              {n > 99 ? "99+" : n}
            </span>
          )}
        </Link>
        {/* Sign out, back in the bar (owner request 2026-12-29), but never one tap from
            Notifications: the button opens a small menu, and signing out is a second tap there.
            A <details>, so it works without JavaScript; the service worker clears saved offline
            results first, as for every sign-out form (sw-register). */}
        <details className={shell.account}>
          <summary className={shell.signOut} aria-label="Account menu">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z" />
            </svg>
            <span className={shell.signOutText}>Account</span>
          </summary>
          <div className={shell.accountMenu}>
            <Link href="/profile" className={shell.accountItem}>
              Profile and settings
            </Link>
            <form method="post" action="/api/auth/sign-out" className={shell.signOutForm}>
              <button type="submit" className={shell.accountItem}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
                </svg>
                Sign out
              </button>
            </form>
          </div>
        </details>
      </div>
    </header>
  );
}
