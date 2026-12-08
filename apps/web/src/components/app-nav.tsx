"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import s from "./shell.module.css";

// Scan sits in the middle, set apart, so the main action is one tap from anywhere on a phone
// (the top bar's "New scan" only shows from 720px). Insights is called "Food log": it is where
// what you ate is kept (owner feedback 2026-12-05: logging was hard to find).
const TABS: readonly { href: string; label: string; icon: string; main?: boolean }[] = [
  { href: "/home", label: "Home", icon: "M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" },
  { href: "/history", label: "History", icon: "M12 7v5l3 2M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9z" },
  { href: "/scan", label: "Scan", icon: "M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2M8 8v8M12 8v8M16 8v8", main: true },
  { href: "/insights", label: "Food log", icon: "M9 3h6a1 1 0 0 1 1 1v1H8V4a1 1 0 0 1 1-1zM8 5H6a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-2M9 11h6M9 15h4" },
  { href: "/profile", label: "Profile", icon: "M12 12a4 4 0 1 0-4-4 4 4 0 0 0 4 4zM4 21a8 8 0 0 1 16 0" },
];

function isActive(pathname: string, href: string) {
  if (href === "/home") return pathname === "/home" || pathname.startsWith("/result/") || pathname.startsWith("/scans/");
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * One nav, two layouts: bottom tab bar on phones, glass side rail on wide screens (CSS only).
 * Inside /admin the admin console's own rail takes the side on wide screens, so this one steps aside there.
 */
export function AppNav({ role }: { role: "user" | "reviewer" | "admin" }) {
  const pathname = usePathname();
  const inAdmin = pathname === "/admin" || pathname.startsWith("/admin/");
  const staff = role === "reviewer" || role === "admin";
  return (
    <nav className={inAdmin ? `${s.nav} ${s.navInAdmin}` : s.nav} aria-label="Main">
      <p className={s.navHeading} aria-hidden="true">
        Menu
      </p>
      <ul className={s.navList}>
        {TABS.map((t) => {
          const active = isActive(pathname, t.href);
          return (
            <li key={t.href}>
              <Link href={t.href} className={`${active ? s.navItemActive : s.navItem}${t.main ? ` ${s.navMain}` : ""}`} aria-current={active ? "page" : undefined}>
                <span className={s.navIcon}>
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d={t.icon} />
                  </svg>
                </span>
                <span>{t.label}</span>
              </Link>
            </li>
          );
        })}
        {staff && (
          <li className={s.navStaff}>
            <Link href="/admin" className={s.navItem}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" />
              </svg>
              <span>Admin console</span>
            </Link>
          </li>
        )}
      </ul>
      <div className={s.navFoot}>
        <p className={s.navFootTitle}>Shopping with allergies?</p>
        <p>Always check the physical pack too: recipes change.</p>
        <Link className={s.navFootLink} href="/help/allergies">
          Read the guide
        </Link>
      </div>
    </nav>
  );
}
