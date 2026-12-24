import "server-only";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { and, eq, gt, isNull, schema } from "@nutrilens/db";
import { config } from "./config";
import { getDb } from "./db";
import { guestPageFor, PATH_HEADER } from "./route-policy";
import { signSession, verifySession } from "./session-token";
import { withNext } from "./validate";

/**
 * Sessions are rows in the database; the cookie carries a signed session id.
 * Revoking the row (sign out, sign out everywhere, account deletion) ends the session
 * immediately, everywhere.
 */

export interface Session {
  sessionId: string;
  userId: string;
  role: "user" | "reviewer" | "admin";
  onboarded: boolean;
  /** True when MFA was verified on this session within the MFA lifetime. */
  mfaFresh: boolean;
}

const nowSec = () => Math.floor(Date.now() / 1000);

export const getSession = cache(async (): Promise<Session | null> => {
  const token = (await cookies()).get(config.sessionCookie)?.value;
  const payload = await verifySession(token, config.sessionSecret, nowSec());
  if (!payload) return null;
  const db = await getDb();
  const [row] = await db
    .select({
      sessionId: schema.sessions.id,
      userId: schema.users.id,
      role: schema.users.role,
      onboardedAt: schema.users.onboardedAt,
      mfaVerifiedAt: schema.sessions.mfaVerifiedAt,
    })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
    .where(and(eq(schema.sessions.id, payload.sub), isNull(schema.sessions.revokedAt), gt(schema.sessions.expiresAt, new Date())))
    .limit(1);
  if (!row) return null;
  const mfaFresh = !!row.mfaVerifiedAt && Date.now() - row.mfaVerifiedAt.getTime() < config.mfaTtlSec * 1000;
  return { sessionId: row.sessionId, userId: row.userId, role: row.role, onboarded: !!row.onboardedAt, mfaFresh };
});

/** The page being asked for (set by the proxy), for `?next=`. Validated by withNext(). */
async function requestedPath(): Promise<string | null> {
  return (await headers()).get(PATH_HEADER);
}

/** Any signed-in user (including mid-onboarding). Signed out: sign-in, then back here. */
export async function requireSession(): Promise<Session> {
  const s = await getSession();
  if (!s) {
    const path = await requestedPath();
    // Search and scan work without an account: their guest pages, not sign-in (route-policy.ts).
    // "/home" is where sign-in lands anyway, but it is kept in ?next= like every other page.
    redirect(guestPageFor(path) ?? withNext("/sign-in", path, {}, ""));
  }
  return s;
}

/** Signed in AND finished onboarding (age confirmed, consent decided). */
export async function requireOnboarded(): Promise<Session> {
  const s = await requireSession();
  if (!s.onboarded) redirect("/onboarding");
  return s;
}

/** Reviewer/admin with fresh two-factor verification (loophole S5). */
export async function requireStaff(): Promise<Session> {
  const s = await requireOnboarded();
  if (s.role !== "admin" && s.role !== "reviewer") redirect("/home");
  if (!s.mfaFresh) redirect(withNext("/mfa", await requestedPath(), {}, "/admin"));
  return s;
}

/** Creates a new session row (new id on every sign-in: no session fixation) and sets the cookie. */
export async function startSession(userId: string): Promise<void> {
  const db = await getDb();
  const ua = (await headers()).get("user-agent")?.slice(0, 200) ?? null;
  const iat = nowSec();
  const exp = iat + config.sessionTtlSec;
  const [row] = await db
    .insert(schema.sessions)
    .values({ userId, expiresAt: new Date(exp * 1000), userAgent: ua })
    .returning({ id: schema.sessions.id });
  const token = await signSession({ sub: row!.id, iat, exp }, config.sessionSecret);
  (await cookies()).set(config.sessionCookie, token, {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: "lax",
    path: "/",
    maxAge: config.sessionTtlSec,
  });
}

export async function endSession(): Promise<void> {
  const s = await getSession();
  if (s) {
    const db = await getDb();
    await db.update(schema.sessions).set({ revokedAt: new Date() }).where(eq(schema.sessions.id, s.sessionId));
  }
  // Not cookies().delete(): that sends no "Secure", and a browser ignores any Set-Cookie for a
  // "__Host-" name without it. On the live site the cookie outlived sign-out, so the header went
  // on showing "Home" to someone signed out (re-audit of 2026-12-10).
  (await cookies()).set(config.sessionCookie, "", { httpOnly: true, secure: config.cookieSecure, sameSite: "lax", path: "/", maxAge: 0 });
}

/** Sign out of all devices. */
export async function revokeAllSessions(userId: string): Promise<void> {
  const db = await getDb();
  await db
    .update(schema.sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(schema.sessions.userId, userId), isNull(schema.sessions.revokedAt)));
}

export async function markSessionMfa(sessionId: string): Promise<void> {
  const db = await getDb();
  await db.update(schema.sessions).set({ mfaVerifiedAt: new Date() }).where(eq(schema.sessions.id, sessionId));
}
