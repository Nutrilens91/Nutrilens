import { AppHeader } from "@/components/app-header";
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
      {/* Sign out is on the profile page now, behind a confirmation (UX audit 2026-11-28). */}
      <AppHeader unread={unread} />
      <AppNav role={session.role} />
      <GuestHistoryMerge />
      <main id="main" className={shell.main} tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}
