import "server-only";
import { timingSafeEqual } from "node:crypto";
import { and, desc, eq, gt, isNull, lt, ne, schema, sql } from "@nutrilens/db";
import { hashPassword, passwordProblem, randomCode, sha256, verifyPassword } from "./crypto";
import { config } from "./config";
import { getDb } from "./db";
import { passwordChangedEmail } from "./email-templates";
import { audit, rateLimit, sendSms, trySendEmail } from "./ops";
import type { Session } from "./session";
import { normalizeNigerianPhone } from "./validate";

/**
 * Sign-in settings on the profile page (UX audit 2026-11-28): change the password, and add a
 * phone number to an existing account, proved by a texted code. Kept out of auth.ts (account
 * creation and sign-in), and built only from its shared helpers (crypto, ops, the auth_tokens
 * table), so no schema change was needed.
 *
 * Like auth.ts, every entry point returns a result CODE that the page maps to a fixed message.
 */

export type SettingsResult =
  | { ok: true }
  | { ok: false; code: "bad_current_password" | "weak_password" | "rate_limited" | "no_password" | "bad_phone" | "phone_taken" | "phone_exists" | "bad_code" };

const fail = (code: Extract<SettingsResult, { ok: false }>["code"]): SettingsResult => ({ ok: false, code });
const OK: SettingsResult = { ok: true };

/** What the profile page needs to know to offer these settings. */
export async function accountSecurity(session: Session): Promise<{ hasPassword: boolean; email: string | null; emailConfirmed: boolean; phone: string | null }> {
  const db = await getDb();
  const [u] = await db
    .select({ hash: schema.users.passwordHash, email: schema.users.email, verifiedAt: schema.users.emailVerifiedAt, phone: schema.users.phone })
    .from(schema.users)
    .where(eq(schema.users.id, session.userId))
    .limit(1);
  return { hasPassword: !!u?.hash, email: u?.email ?? null, emailConfirmed: !!u?.verifiedAt, phone: u?.phone ?? null };
}

// ---------------------------------------------------------------- change password

/**
 * Needs the current password. Afterwards every OTHER session of the account is signed out (the
 * device making the change stays signed in), as a reset does for all of them.
 */
export async function changePassword(session: Session, input: { current: unknown; next: unknown }): Promise<SettingsResult> {
  const current = typeof input.current === "string" ? input.current.slice(0, 200) : "";
  const next = typeof input.next === "string" ? input.next : "";
  if (!(await rateLimit(`pwchange:user:${session.userId}`, 5, 900))) return fail("rate_limited");
  const db = await getDb();
  const [u] = await db
    .select({ hash: schema.users.passwordHash, email: schema.users.email, verifiedAt: schema.users.emailVerifiedAt })
    .from(schema.users)
    .where(eq(schema.users.id, session.userId))
    .limit(1);
  // Phone-only accounts sign in with a code and have no password to change.
  if (!u?.hash) return fail("no_password");
  if (!current || !(await verifyPassword(current, u.hash))) {
    await audit("auth.password_change_failed", { actorId: session.userId });
    return fail("bad_current_password");
  }
  if (passwordProblem(next)) return fail("weak_password");
  await db.update(schema.users).set({ passwordHash: await hashPassword(next) }).where(eq(schema.users.id, session.userId));
  await db
    .update(schema.sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(schema.sessions.userId, session.userId), ne(schema.sessions.id, session.sessionId), isNull(schema.sessions.revokedAt)));
  await audit("auth.password_changed", { actorId: session.userId });
  // Security notice, to a confirmed address only (an unconfirmed one may not be the owner's).
  if (u.email && u.verifiedAt) await trySendEmail(u.email, passwordChangedEmail(config.appUrl, new Date()), "password changed");
  return OK;
}

// ---------------------------------------------------------------- add a phone number

/**
 * The code is an ordinary phone_otp token, but filed under "add-phone:<user id>" rather than the
 * number, so it can never be used to sign in (sign-in looks tokens up by the number), and the
 * number waiting to be confirmed travels in the token row, not in a cookie or the URL.
 */
const addPhoneId = (userId: string) => `add-phone:${userId}`;
const codeHash = (identifier: string, code: string) => sha256(`phone_otp:${identifier}:${code}`);

export async function requestPhoneAdd(session: Session, phoneInput: unknown): Promise<SettingsResult> {
  const phone = normalizeNigerianPhone(phoneInput);
  if (!phone) return fail("bad_phone");
  const db = await getDb();
  const [u] = await db.select({ phone: schema.users.phone }).from(schema.users).where(eq(schema.users.id, session.userId)).limit(1);
  if (u?.phone) return fail("phone_exists");
  // Same per-number limit as sign-in codes (shared key), plus one per account.
  if (!(await rateLimit(`otp:phone:${phone}`, 3, 900)) || !(await rateLimit(`phoneadd:user:${session.userId}`, 5, 3600))) return fail("rate_limited");
  const identifier = addPhoneId(session.userId);
  const code = randomCode();
  // One live code per account: older ones stop working.
  await db
    .update(schema.authTokens)
    .set({ usedAt: new Date() })
    .where(and(eq(schema.authTokens.kind, "phone_otp"), eq(schema.authTokens.identifier, identifier), isNull(schema.authTokens.usedAt)));
  await db.insert(schema.authTokens).values({
    kind: "phone_otp",
    identifier,
    userId: session.userId,
    tokenHash: codeHash(identifier, code),
    payload: phone,
    expiresAt: new Date(Date.now() + 600_000),
  });
  await sendSms(phone, `Your NutriLens code to add this number to your account is ${code}. It expires in 10 minutes. Never share it.`);
  await audit("account.phone_code_requested", { actorId: session.userId });
  return OK;
}

export async function verifyPhoneAdd(session: Session, codeInput: unknown): Promise<SettingsResult> {
  const code = typeof codeInput === "string" ? codeInput.trim() : "";
  if (!/^\d{6}$/.test(code)) return fail("bad_code");
  if (!(await rateLimit(`phoneaddverify:user:${session.userId}`, 20, 900))) return fail("rate_limited");
  const identifier = addPhoneId(session.userId);
  const db = await getDb();
  const [row] = await db
    .select()
    .from(schema.authTokens)
    .where(
      and(
        eq(schema.authTokens.kind, "phone_otp"),
        eq(schema.authTokens.identifier, identifier),
        isNull(schema.authTokens.usedAt),
        gt(schema.authTokens.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(schema.authTokens.createdAt))
    .limit(1);
  if (!row) return fail("bad_code");
  // Count the attempt before comparing, in one statement (as sign-in does): at most 5 tries.
  const [counted] = await db
    .update(schema.authTokens)
    .set({ attempts: sql`${schema.authTokens.attempts} + 1` })
    .where(and(eq(schema.authTokens.id, row.id), lt(schema.authTokens.attempts, 5), isNull(schema.authTokens.usedAt)))
    .returning({ id: schema.authTokens.id });
  if (!counted) return fail("bad_code");
  const expected = Buffer.from(row.tokenHash);
  const got = Buffer.from(codeHash(identifier, code));
  if (expected.length !== got.length || !timingSafeEqual(expected, got)) return fail("bad_code");
  const [used] = await db
    .update(schema.authTokens)
    .set({ usedAt: new Date() })
    .where(and(eq(schema.authTokens.id, row.id), isNull(schema.authTokens.usedAt)))
    .returning({ id: schema.authTokens.id });
  if (!used) return fail("bad_code");

  const phone = normalizeNigerianPhone(row.payload);
  if (!phone) return fail("bad_code");
  // Safe to say the number is taken: the person has just proved they own it.
  const [other] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.phone, phone)).limit(1);
  if (other && other.id !== session.userId) return fail("phone_taken");
  try {
    const set = await db
      .update(schema.users)
      .set({ phone, phoneVerifiedAt: new Date() })
      .where(and(eq(schema.users.id, session.userId), isNull(schema.users.phone)))
      .returning({ id: schema.users.id });
    if (!set.length) return fail("phone_exists");
  } catch {
    // The unique index on users.phone: another account took the number meanwhile.
    return fail("phone_taken");
  }
  await audit("account.phone_added", { actorId: session.userId });
  return OK;
}
