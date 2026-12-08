"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import a from "./admin.module.css";

type Role = "user" | "reviewer" | "admin";
type Item = { href: string; label: string; icon: string; adminOnly?: boolean };

/** Admin console destinations, grouped by job. Admin-only pages also 404 for reviewers on the server. */
const GROUPS: { title: string; items: Item[] }[] = [
  {
    title: "Overview",
    items: [
      { href: "/admin", label: "Dashboard", icon: "M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z" },
      { href: "/admin/launch", label: "Launch gates", icon: "M4 21V4M4 4h13l-2 4 2 4H4" },
    ],
  },
  {
    title: "Review",
    items: [
      { href: "/admin/queue", label: "Review queue", icon: "M22 12h-6l-2 3h-4l-2-3H2M5.5 5h13L22 12v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6z" },
      { href: "/admin/pending", label: "Pending changes", icon: "M12 8v4l3 3M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z" },
      { href: "/admin/verify", label: "Verify products", icon: "M9 12l2 2 4-4M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z" },
      { href: "/admin/removed", label: "Removed products", icon: "M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" },
      { href: "/admin/judgments", label: "Grade options", icon: "M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z" },
    ],
  },
  {
    title: "Catalogue",
    items: [
      { href: "/admin/products", label: "Products", icon: "M21 8l-9-5-9 5 9 5 9-5zM3 8v8l9 5 9-5V8M12 13v8" },
      { href: "/admin/coverage", label: "Coverage", icon: "M3 3v18h18M7 15l4-4 3 3 5-6" },
      { href: "/admin/products/new", label: "New product", icon: "M12 5v14M5 12h14" },
      { href: "/admin/import", label: "Import", icon: "M12 3v12M7 10l5 5 5-5M5 21h14" },
      { href: "/admin/off", label: "Open Food Facts", icon: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" },
      { href: "/admin/categories", label: "Categories", icon: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z", adminOnly: true },
      { href: "/admin/rules", label: "Rules", icon: "M9 11l3 3 8-8M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9" },
    ],
  },
  {
    title: "Commerce",
    items: [
      { href: "/admin/partners", label: "Partners", icon: "M3 21h18M5 21V8l7-5 7 5v13M9 21v-6h6v6", adminOnly: true },
      { href: "/admin/offers", label: "Offers", icon: "M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8zM7.5 7.5h.01", adminOnly: true },
    ],
  },
  {
    title: "Governance",
    items: [
      { href: "/admin/users", label: "Users", icon: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8", adminOnly: true },
      { href: "/admin/audit", label: "Audit log", icon: "M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M8 13h8M8 17h5" },
    ],
  },
];

/** The most specific matching destination wins, so /admin/products/new doesn't also light up Products. */
function activeHref(pathname: string, items: Item[]): string | null {
  let best: string | null = null;
  for (const i of items) {
    const hit = i.href === "/admin" ? pathname === "/admin" : pathname === i.href || pathname.startsWith(`${i.href}/`);
    if (hit && (!best || i.href.length > best.length)) best = i.href;
  }
  return best;
}

function Icon({ d }: { d: string }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

/**
 * One nav, two layouts (CSS only): a sticky, scrollable chip row under the top bar on phones,
 * and a full-height glass rail on wide screens (in place of the app's own menu).
 */
export function AdminNav({ role }: { role: Role }) {
  const pathname = usePathname();
  const groups = GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => !i.adminOnly || role === "admin") })).filter((g) => g.items.length);
  const active = activeHref(pathname, groups.flatMap((g) => g.items));

  return (
    <nav aria-label="Admin" className={a.rail}>
      <div className={a.railHead}>
        <span className={a.railTitle}>Admin console</span>
        <span className={role === "admin" ? a.roleAdmin : a.roleReviewer}>{role === "admin" ? "Admin" : "Reviewer"}</span>
      </div>
      <div className={a.railScroll}>
        {groups.map((g) => (
          <div key={g.title} className={a.railGroup}>
            <p className={a.railGroupTitle} aria-hidden="true">
              {g.title}
            </p>
            <ul className={a.railList}>
              {g.items.map((i) => {
                const on = i.href === active;
                return (
                  <li key={i.href}>
                    <Link href={i.href} className={on ? a.railItemActive : a.railItem} aria-current={on ? "page" : undefined}>
                      <Icon d={i.icon} />
                      <span>{i.label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      <Link href="/home" className={a.railExit}>
        <Icon d="M15 18l-6-6 6-6" />
        <span>Back to NutriLens</span>
      </Link>
    </nav>
  );
}
