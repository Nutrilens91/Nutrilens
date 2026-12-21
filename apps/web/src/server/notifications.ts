import "server-only";
import { and, count, desc, eq, isNull, schema, withSystem, withUser, type NotificationKind } from "@nutrilens/db";
import { config } from "./config";
import { getDb } from "./db";
import { notificationEmail, type EmailMessage } from "./email-templates";
import { redactErrorMessage } from "./redact";
import { audit, rateLimit, sendEmail } from "./ops";
import type { Session } from "./session";

/**
 * Notifications (F18): an in-app inbox plus an email copy (unless the person turned email off).
 *
 * Never put health data in a notification: no allergy, condition or ingredient names, and no
 * "not suitable for your X". Safety alerts say only that a product has a new result; the
 * person opens the app (signed in) to see why. The email for a safety alert is fixed text.
 */

const UUID = /^[0-9a-f-]{36}$/i;

export interface NotifyInput {
  kind: NotificationKind;
  title: string;
  body: string;
  /** In-app path, e.g. "/result/noodles". Never a full URL. */
  href?: string | null;
  /** One notification per (user, key): repeated calls with the same key do nothing. */
  dedupeKey?: string | null;
}

/** Fixed email text for safety alerts: says nothing about the person's health. */
export const SAFETY_EMAIL_TEXT = "A product you saved or ate has a new result. Open NutriLens to see it.";

export function safeHref(href: string | null | undefined): string | null {
  if (!href) return null;
  // Our own paths only: "/x", never "//host" or "/\host" (open-redirect lookalikes).
  if (!/^\/(?![/\\])[A-Za-z0-9\-._~/?=&%]*$/.test(href) || href.length > 300) return null;
  return href;
}

/** The email copy of a notification. A safety alert's says nothing about the person's health. */
export function emailFor(n: Pick<NotifyInput, "kind" | "body">, title: string): EmailMessage {
  return n.kind === "safety_alert"
    ? notificationEmail(config.appUrl, "A product you saved has a new result", SAFETY_EMAIL_TEXT)
    : notificationEmail(config.appUrl, title, n.body);
}

/**
 * Adds a notification (system side, used by review decisions and background jobs).
 * Returns true if a new one was created (false for duplicates, bad input or deleted users).
 */
export async function notify(userId: string, n: NotifyInput): Promise<boolean> {
  if (!UUID.test(userId)) return false;
  const title = n.title.trim().slice(0, 120);
  const body = n.body.trim().slice(0, 600);
  if (!title || !body) return false;
  const href = safeHref(n.href);
  const db = await getDb();
  let created = false;
  try {
    const rows = await withSystem(db, (tx) =>
      tx
        .insert(schema.notifications)
        .values({ userId, kind: n.kind, title, body, href, dedupeKey: n.dedupeKey?.slice(0, 200) ?? null })
        .onConflictDoNothing()
        .returning({ id: schema.notifications.id }),
    );
    created = rows.length > 0;
  } catch {
    // The account was deleted in the meantime (foreign key): nothing to tell.
    return false;
  }
  if (!created) return false;

  const [u] = await db
    .select({ email: schema.users.email, on: schema.users.notifyEmail, verifiedAt: schema.users.emailVerifiedAt })
    .from(schema.users)
    .where(eq(schema.users.id, userId))
    .limit(1);
  // Email copies only to a confirmed address (fix list 2026-11-28 P1-8); the in-app notification stays.
  if (u?.email && u.on && u.verifiedAt) {
    try {
      await sendEmail(u.email, emailFor({ kind: n.kind, body }, title));
    } catch (e) {
      // The in-app notification is the record; a failed email copy doesn't undo it.
      console.error(JSON.stringify({ level: "error", at: new Date().toISOString(), message: `notification email failed: ${redactErrorMessage(e)}` }));
    }
  }
  return true;
}

// ---------------------------------------------------------------- the person's own inbox

export interface MyNotification {
  id: number;
  kind: NotificationKind;
  title: string;
  body: string;
  href: string | null;
  read: boolean;
  createdAt: Date;
}

export async function listMyNotifications(session: Session, limit = 50): Promise<MyNotification[]> {
  const db = await getDb();
  const rows = await withUser(db, session.userId, (tx) =>
    tx.select().from(schema.notifications).orderBy(desc(schema.notifications.createdAt), desc(schema.notifications.id)).limit(limit),
  );
  return rows.map((r) => ({ id: r.id, kind: r.kind, title: r.title, body: r.body, href: safeHref(r.href), read: !!r.readAt, createdAt: r.createdAt }));
}

export async function unreadCount(session: Session): Promise<number> {
  const db = await getDb();
  const [r] = await withUser(db, session.userId, (tx) => tx.select({ n: count() }).from(schema.notifications).where(isNull(schema.notifications.readAt)));
  return Number(r?.n ?? 0);
}

/** Marks one (id) or all (id = "all") as read. Someone else's id matches nothing (row-level security). */
export async function markRead(session: Session, id: number | "all"): Promise<"ok" | "rate_limited" | "invalid"> {
  if (id !== "all" && (!Number.isSafeInteger(id) || id <= 0)) return "invalid";
  if (!(await rateLimit(`notif:${session.userId}`, 120, 3600))) return "rate_limited";
  const db = await getDb();
  await withUser(db, session.userId, (tx) =>
    tx
      .update(schema.notifications)
      .set({ readAt: new Date() })
      .where(and(isNull(schema.notifications.readAt), id === "all" ? undefined : eq(schema.notifications.id, id))),
  );
  return "ok";
}

export async function getNotifyEmail(session: Session): Promise<boolean> {
  const db = await getDb();
  const [u] = await db.select({ on: schema.users.notifyEmail }).from(schema.users).where(eq(schema.users.id, session.userId)).limit(1);
  return u?.on ?? true;
}

export async function setNotifyEmail(session: Session, on: boolean): Promise<"ok" | "rate_limited"> {
  if (!(await rateLimit(`notif-pref:${session.userId}`, 30, 3600))) return "rate_limited";
  const db = await getDb();
  await db.update(schema.users).set({ notifyEmail: on }).where(eq(schema.users.id, session.userId));
  await audit(on ? "notifications.email_on" : "notifications.email_off", { actorId: session.userId });
  return "ok";
}
