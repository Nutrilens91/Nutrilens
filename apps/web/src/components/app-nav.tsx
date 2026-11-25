"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import s from "./shell.module.css";

const TABS = [
  { href: "/home", label: "Home", icon: "M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" },
  { href: "/history", label: "History", icon: "M12 7v5l3 2M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9z" },
  { href: "/insights", label: "Insights", icon: "M4 20V10M10 20V4M16 20v-7M22 20H2" },
  { href: "/profile", label: "Profile", icon: "M12 12a4 4 0 1 0-4-4 4 4 0 0 0 4 4zM4 21a8 8 0 0 1 16 0" },
] as const;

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
              <Link href={t.href} className={active ? s.navItemActive : s.navItem} aria-current={active ? "page" : undefined}>
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={t.icon} />
                </svg>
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
