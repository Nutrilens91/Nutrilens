import type { Metadata } from "next";
import Link from "next/link";
import { Notice } from "@/components/notice";
import s from "@/components/ui.module.css";
import { listMyNotifications } from "@/server/notifications";
import { requireOnboarded } from "@/server/session";
import n from "./notifications.module.css";

export const metadata: Metadata = { title: "Notifications" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const KIND_TEXT = {
  safety_alert: "Safety alert",
  submission_decision: "Your submission",
  report_resolved: "Your report",
} as const;

/** The inbox (F18): submission decisions, report outcomes and safety alerts. */
export default async function NotificationsPage({ searchParams }: Props) {
  const session = await requireOnboarded();
  const sp = await searchParams;
  const items = await listMyNotifications(session, 100);
  const unread = items.filter((i) => !i.read).length;

  return (
    <div className={s.page}>
      <div className={s.stack}>
        <h1 className={s.h1}>Notifications</h1>
        <p className={s.lead}>
          {unread ? `${unread} new` : "You're all caught up."} Email copies can be turned off in your <Link href="/profile#notifications">profile</Link>.
        </p>
      </div>
      <Notice e={sp.e} />

      {unread > 0 && (
        <form method="post" action="/api/me/notifications/read" className={s.listForm}>
          <input type="hidden" name="id" value="all" />
          <button className={s.btnSecondary} type="submit">
            Mark all as read
          </button>
        </form>
      )}

      {items.length === 0 && <p className={s.lead}>Nothing yet. We&apos;ll tell you here when a reviewer decides on something you sent, or when a product you saved gets a new result.</p>}

      <ul className={n.list}>
        {items.map((item) => (
          <li key={item.id} className={`${n.item} ${item.read ? "" : n.unread} ${item.kind === "safety_alert" ? n.alert : ""}`}>
            <p className={n.meta}>
              {!item.read && <span className={n.dot}>New</span>}
              {KIND_TEXT[item.kind]} · {item.createdAt.toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" })}
            </p>
            <p className={s.listTitle}>{item.title}</p>
            <p className={n.body}>{item.body}</p>
            <div className={n.actions}>
              {item.href && (
                <Link className={n.open} href={item.href}>
                  {item.kind === "safety_alert" ? "See the new result" : "Open"}
                </Link>
              )}
              {!item.read && (
                <form method="post" action="/api/me/notifications/read" className={s.listForm}>
                  <input type="hidden" name="id" value={String(item.id)} />
                  <button className={s.textButton} type="submit">
                    Mark as read
                  </button>
                </form>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
