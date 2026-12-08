import Link from "next/link";
import { SignedInSwitch } from "./signed-in";
import s from "./ui.module.css";

/** Top links on public pages (which can't know whether you're signed in). */
export function PublicBar() {
  return (
    <div className={s.publicFloat}>
      <Link href="/" className={s.publicBrand}>
        <span className={s.publicMark} aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-3.5-3.5" />
          </svg>
        </span>
        NutriLens
      </Link>
      {/* Signed in, the links go to your own search and scan (Retest 1 P4-03). */}
      <SignedInSwitch
        guest={
          <nav aria-label="Public" className={s.publicNav}>
            <Link href="/browse">Search</Link>
            <Link href="/browse/scan">Scan</Link>
            {/* Signed out, say so (UX audit 2026-11-28: "My account" read as if you were signed in). */}
            <Link href="/sign-in" className={s.publicCta}>
              Sign in
            </Link>
          </nav>
        }
        user={
          <nav aria-label="Main" className={s.publicNav}>
            <Link href="/search">Search</Link>
            <Link href="/scan">Scan</Link>
            <Link href="/home" className={s.publicCta}>
              Home
            </Link>
          </nav>
        }
      />
    </div>
  );
}
