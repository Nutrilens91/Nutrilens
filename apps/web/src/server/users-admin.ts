import "server-only";
import { and, count, desc, eq, gt, isNull, lt, or, schema, sql, withSystem } from "@nutrilens/db";
import { getDb } from "./db";
import { audit } from "./ops";
import { auditEntries } from "./review";
import { revokeAllSessions, type Session } from "./session";
import { submitterLimit, submitterRecord } from "./submissions";

/**
 * Users and roles (plan A6): search accounts, assign reviewer/admin, stop submitters, reset
 * two-step verification, sign an account out everywhere. Admins only; every function checks
 * the role itself (pages and actions check too). Every change is audited (A7).
 *
 * Health data is never read here: staff see account fields and the submitter record only.
 */

export type Role = "user" | "reviewer" | "admin";
export const ROLES: readonly Role[] = ["user", "reviewer", "admin"];
export const ROLE_LABEL: Record<Role, string> = { user: "Shopper", reviewer: "Reviewer", admin: "Admin" };
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isAdmin = (s: Session) => s.role === "admin";
const clean = (t: string, max: number) => t.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);

export interface UserRow {
  id: string;
  email: string | null;
  phone: string | null;
  role: Role;
  verified: boolean;
  mfaEnabled: boolean;
  submittingSuspended: boolean;
  createdAt: Date;
}

const rowOf = (u: typeof schema.users.$inferSelect): UserRow => ({
  id: u.id,
  email: u.email,
  phone: u.phone,
  role: u.role,
  verified: !!(u.emailVerifiedAt || u.phoneVerifiedAt),
  mfaEnabled: !!u.mfaEnabledAt,
  submittingSuspended: !!u.submittingSuspendedAt,
  createdAt: u.createdAt,
});

/** Parses the list filters from the query string (anything unexpected is ignored). */
export function parseUserFilters(sp: Record<string, string | string[] | undefined>) {
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const role = one("role");
  const before = one("before");
  return {
    q: clean(one("q"), 80),
    role: (ROLES as readonly string[]).includes(role) ? (role as Role) : null,
    suspended: one("suspended") === "1",
    before: /^\d{1,15}_[0-9a-f-]{36}$/i.test(before) ? before : null,
  };
}

/** Newest first, 50 a page. `q`: part of an email, a phone number, or an exact account id. */
export async function listUsers(
  session: Session,
  f: ReturnType<typeof parseUserFilters>,
  limit = 50,
): Promise<{ items: UserRow[]; next: string | null } | null> {
  if (!isAdmin(session)) return null;
  const db = await getDb();
  const term = f.q.toLowerCase();
  const like = `%${term.replace(/[%_\\]/g, "\\$&")}%`;
  const digits = term.replace(/[^\d+]/g, "");
  const ms = sql`floor(extract(epoch from ${schema.users.createdAt}) * 1000)::bigint`;
  const [cMs, cId] = f.before ? f.before.split("_") : [];
  const where = and(
    term
      ? or(
          sql`${schema.users.email} ILIKE ${like}`,
          digits.length >= 4 ? sql`${schema.users.phone} LIKE ${`%${digits.replace(/^0/, "")}%`}` : undefined,
          ID.test(term) ? eq(schema.users.id, term) : undefined,
        )
      : undefined,
    f.role ? eq(schema.users.role, f.role) : undefined,
    f.suspended ? sql`${schema.users.submittingSuspendedAt} IS NOT NULL` : undefined,
    cMs && cId ? or(sql`${ms} < ${Number(cMs)}::bigint`, and(sql`${ms} = ${Number(cMs)}::bigint`, lt(schema.users.id, cId))) : undefined,
  );
  const rows = await db
    .select({ u: schema.users, ms: sql<string>`(${ms})::text` })
    .from(schema.users)
    .where(where)
    .orderBy(desc(ms), desc(schema.users.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = rows.length > limit ? page[page.length - 1] : undefined;
  return { items: page.map((r) => rowOf(r.u)), next: last ? `${last.ms}_${last.u.id}` : null };
}

export async function roleCounts(session: Session): Promise<Record<Role, number> | null> {
  if (!isAdmin(session)) return null;
  const db = await getDb();
  const rows = await db.select({ role: schema.users.role, n: count() }).from(schema.users).groupBy(schema.users.role);
  const out: Record<Role, number> = { user: 0, reviewer: 0, admin: 0 };
  for (const r of rows) out[r.role] = Number(r.n);
  return out;
}

export interface UserDetail extends UserRow {
  onboarded: boolean;
  record: { approved: number; rejected: number; total: number; dailyLimit: number };
  activeSessions: number;
  lastSignIn: Date | null;
  /** Reviews this person has claimed and not finished (released when they lose the role). */
  openClaims: number;
  history: { id: number; action: string; at: Date; by: string | null; metadata: unknown }[];
}

export async function getUserForAdmin(session: Session, id: string): Promise<UserDetail | null> {
  if (!isAdmin(session) || !ID.test(id)) return null;
  const db = await getDb();
  const [u] = await db.select().from(schema.users).where(eq(schema.users.id, id)).limit(1);
  if (!u) return null;
  const now = new Date();
  const [rec, sess, claims, history] = await Promise.all([
    submitterRecord(id),
    db
      .select({ n: count(), last: sql<Date | null>`max(${schema.sessions.createdAt})` })
      .from(schema.sessions)
      .where(and(eq(schema.sessions.userId, id), isNull(schema.sessions.revokedAt), gt(schema.sessions.expiresAt, now))),
    withSystem(db, async (tx) => {
      const live = sql`claimed_until > now()`;
      const [a] = await tx.select({ n: count() }).from(schema.submissions).where(and(eq(schema.submissions.claimedBy, id), live));
      const [b] = await tx.select({ n: count() }).from(schema.reports).where(and(eq(schema.reports.claimedBy, id), live));
      return Number(a?.n ?? 0) + Number(b?.n ?? 0);
    }),
    auditEntries({ target: `user:${id}`, limit: 30 }),
  ]);
  const last = sess[0]?.last;
  return {
    ...rowOf(u),
    onboarded: !!u.onboardedAt,
    record: { ...rec, dailyLimit: submitterLimit(rec.approved, rec.rejected) },
    activeSessions: Number(sess[0]?.n ?? 0),
    lastSignIn: last ? new Date(last) : null,
    openClaims: claims,
    history: history.map((h) => ({ id: h.e.id, action: h.e.action, at: h.e.createdAt, by: h.email, metadata: h.e.metadata })),
  };
}

export type ChangeResult = { ok: true; message: string } | { ok: false; error: string };

/**
 * Changes someone's role. Rules:
 * - admins only, never their own role (another admin must do it, so nobody locks themselves out
 *   or quietly promotes themselves back);
 * - there is always at least one admin (checked under a lock, so two admins can't demote
 *   each other at the same moment);
 * - staff need a verified email or phone (their sign-in is the staff account's security);
 * - a reason is required and goes in the audit log;
 * - losing a staff role releases their claimed reviews and signs them out everywhere.
 */
export async function setUserRole(session: Session, userId: string, role: string, reason: string): Promise<ChangeResult> {
  if (!isAdmin(session)) return { ok: false, error: "Only admins can change roles." };
  if (!ID.test(userId)) return { ok: false, error: "Account not found." };
  if (userId === session.userId) return { ok: false, error: "You can't change your own role. Ask another admin." };
  if (!(ROLES as readonly string[]).includes(role)) return { ok: false, error: "Choose user, reviewer or admin." };
  const why = clean(reason, 300);
  if (why.length < 3) return { ok: false, error: "Give a reason (it goes in the audit log)." };
  const to = role as Role;

  const db = await getDb();
  const r = await db.transaction(async (tx): Promise<{ ok: false; error: string } | { ok: true; from: Role }> => {
    // Lock every admin row (and the target) so the "last admin" check can't race.
    const admins = await tx.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.role, "admin")).for("update");
    const [u] = await tx.select().from(schema.users).where(eq(schema.users.id, userId)).for("update");
    if (!u) return { ok: false, error: "Account not found." };
    if (u.role === to) return { ok: false, error: `This account is already ${to === "user" ? "a shopper (no staff role)" : `a${to === "admin" ? "n" : ""} ${to}`}.` };
    if (u.role === "admin" && admins.length <= 1) return { ok: false, error: "This is the only admin. Make someone else an admin first." };
    if (to !== "user" && !u.emailVerifiedAt && !u.phoneVerifiedAt) return { ok: false, error: "Staff accounts need a verified email or phone number first." };
    await tx.update(schema.users).set({ role: to }).where(eq(schema.users.id, userId));
    return { ok: true, from: u.role };
  });
  if (!r.ok) return r;

  const demoted = to === "user";
  if (demoted) {
    await withSystem(db, async (tx) => {
      await tx.update(schema.submissions).set({ claimedBy: null, claimedUntil: null }).where(eq(schema.submissions.claimedBy, userId));
      await tx.update(schema.reports).set({ claimedBy: null, claimedUntil: null }).where(eq(schema.reports.claimedBy, userId));
    });
    await revokeAllSessions(userId);
  }
  await audit("role.set", { actorId: session.userId, target: `user:${userId}`, metadata: { from: r.from, role: to, reason: why, via: "admin" } });
  const label = to === "user" ? "shopper (no staff role)" : to;
  return {
    ok: true,
    message: demoted
      ? `Now a ${label}. Their claimed reviews were released and they were signed out everywhere.`
      : `Now ${to === "admin" ? "an" : "a"} ${label}. They must set up two-step verification before they can open /admin.`,
  };
}

/** For a lost phone: clears two-step verification and signs them out; they set it up again. */
export async function resetUserMfa(session: Session, userId: string, reason: string): Promise<ChangeResult> {
  if (!isAdmin(session)) return { ok: false, error: "Only admins can reset two-step verification." };
  if (!ID.test(userId)) return { ok: false, error: "Account not found." };
  if (userId === session.userId) return { ok: false, error: "You can't reset your own two-step verification here. Ask another admin." };
  const why = clean(reason, 300);
  if (why.length < 3) return { ok: false, error: "Give a reason (it goes in the audit log)." };
  const db = await getDb();
  const rows = await db
    .update(schema.users)
    .set({ mfaSecretEnc: null, mfaEnabledAt: null, mfaLastStep: null })
    .where(eq(schema.users.id, userId))
    .returning({ id: schema.users.id });
  if (!rows.length) return { ok: false, error: "Account not found." };
  await revokeAllSessions(userId);
  await audit("user.mfa_reset", { actorId: session.userId, target: `user:${userId}`, metadata: { reason: why } });
  return { ok: true, message: "Two-step verification cleared and every session ended. They set it up again at their next staff sign-in." };
}

export async function signOutUserEverywhere(session: Session, userId: string): Promise<ChangeResult> {
  if (!isAdmin(session)) return { ok: false, error: "Only admins can do this." };
  if (!ID.test(userId)) return { ok: false, error: "Account not found." };
  if (userId === session.userId) return { ok: false, error: "Use “Sign out of all devices” on your own profile instead." };
  const db = await getDb();
  const [u] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.id, userId)).limit(1);
  if (!u) return { ok: false, error: "Account not found." };
  await revokeAllSessions(userId);
  await audit("user.sessions_revoked", { actorId: session.userId, target: `user:${userId}` });
  return { ok: true, message: "Signed out on every device." };
}
