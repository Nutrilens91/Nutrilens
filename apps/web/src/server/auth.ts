import "server-only";
import { timingSafeEqual } from "node:crypto";
import { and, desc, eq, gt, isNull, lt, or, schema, sql, type TokenKind } from "@nutrilens/db";
import { config } from "./config";
import {
  decrypt,
  dummyPasswordHash,
  encrypt,
  hashPassword,
  newTotpSecret,
  otpauthUri,
  passwordProblem,
  randomCode,
  randomToken,
  sha256,
  verifyPassword,
  verifyTotp,
} from "./crypto";
import { getDb } from "./db";
import { confirmExistingEmail, passwordChangedEmail, resetPasswordEmail, signupConfirmEmail, signupExistingEmail, welcomeEmail } from "./email-templates";
import { audit, clientIp, rateLimit, sendEmail, sendSms, trySendEmail, verifyCaptcha } from "./ops";
import { markSessionMfa, revokeAllSessions, startSession, type Session } from "./session";
import { normalizeEmail, normalizeNigerianPhone } from "./validate";

/**
 * Account flows. Every public entry point returns a result CODE, never details about
 * whether an account exists (loophole W11). Pages map codes to fixed messages.
 */

export type AuthResult =
  | { ok: true }
  | { ok: false; code: "invalid_input" | "weak_password" | "captcha" | "rate_limited" | "bad_credentials" | "bad_token" | "bad_code" | "invite_required" | "email_taken" };

const fail = (code: Extract<AuthResult, { ok: false }>["code"]): AuthResult => ({ ok: false, code });
const OK: AuthResult = { ok: true };

const tokenHash = (kind: TokenKind, identifier: string, raw: string) => sha256(`${kind}:${identifier}:${raw}`);

async function issueToken(kind: TokenKind, identifier: string, raw: string, ttlSec: number, extra: { userId?: string; payload?: string } = {}) {
  const db = await getDb();
  // One live token per identifier and kind: older ones stop working.
  await db
    .update(schema.authTokens)
    .set({ usedAt: new Date() })
    .where(and(eq(schema.authTokens.kind, kind), eq(schema.authTokens.identifier, identifier), isNull(schema.authTokens.usedAt)));
  await db.insert(schema.authTokens).values({
    kind,
    identifier,
    tokenHash: tokenHash(kind, identifier, raw),
    expiresAt: new Date(Date.now() + ttlSec * 1000),
    userId: extra.userId,
    payload: extra.payload,
  });
}

/** Link tokens carry the identifier inside them so the hash can be recomputed. */
const packLink = (identifier: string, raw: string) => `${Buffer.from(identifier).toString("base64url")}.${raw}`;
function unpackLink(token: unknown): { identifier: string; raw: string } | null {
  if (typeof token !== "string" || token.length > 400) return null;
  const [id, raw] = token.split(".");
  if (!id || !raw) return null;
  try {
    return { identifier: Buffer.from(id, "base64url").toString("utf8"), raw };
  } catch {
    return null;
  }
}

async function consumeLinkToken(kind: TokenKind, token: unknown) {
  const parts = unpackLink(token);
  if (!parts) return null;
  const db = await getDb();
  const [row] = await db
    .update(schema.authTokens)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(schema.authTokens.kind, kind),
        eq(schema.authTokens.tokenHash, tokenHash(kind, parts.identifier, parts.raw)),
        isNull(schema.authTokens.usedAt),
        gt(schema.authTokens.expiresAt, new Date()),
      ),
    )
    .returning();
  return row ?? null;
}

// ---------------------------------------------------------------- closed beta (Phase 8)

/**
 * Invite-only switch for the closed beta (docs/beta-plan.md). When BETA_INVITE_CODES is set
 * (comma-separated cohort codes, 8+ characters each, e.g. "LAG-2026-A7Q3,ABJ-2026-K2M9"), new
 * accounts need one of the codes. Existing accounts always sign in. Codes name a cohort, not a
 * person, and are never stored with the account. Unset = open sign-up.
 */
export function betaInviteCodes(env: string | undefined = process.env.BETA_INVITE_CODES): string[] {
  return (env ?? "")
    .split(",")
    .map((c) => c.trim().toUpperCase())
    .filter((c) => c.length >= 8);
}

export function inviteAccepted(code: unknown, codes: readonly string[] = betaInviteCodes()): boolean {
  if (!codes.length) return true;
  if (typeof code !== "string" || code.length > 64) return false;
  const got = Buffer.from(sha256(code.trim().toUpperCase()));
  // Compare hashes in constant time so response timing doesn't leak a code's prefix.
  return codes.map((c) => timingSafeEqual(got, Buffer.from(sha256(c)))).includes(true);
}

// ---------------------------------------------------------------- email + password

/**
 * Sign-up never reveals whether the email is registered, and never creates the account
 * until the emailed link is opened. It takes no password: the password is chosen on the
 * confirm page, by the person who can open the link (finding S-01). When it travelled with
 * the token, someone signing up with your address after you could set the password of the
 * account you then confirmed.
 */
export async function signUp(input: { email: unknown; captcha: unknown; invite?: unknown }): Promise<AuthResult> {
  const email = normalizeEmail(input.email);
  if (!email) return fail("invalid_input");
  if (!(await verifyCaptcha(input.captcha))) return fail("captcha");
  const ip = await clientIp();
  if (!(await ipLimit("signup", ip, 10, 3600)) || !(await rateLimit(`signup:email:${email}`, 3, 3600))) return fail("rate_limited");
  // Checked before looking the email up, so the answer never depends on whether it's registered (W11).
  if (!inviteAccepted(input.invite)) {
    await audit("auth.signup_invite_refused");
    return fail("invite_required");
  }

  const db = await getDb();
  const [existing] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email)).limit(1);
  if (existing) {
    await sendEmail(email, signupExistingEmail(config.appUrl));
    await audit("auth.signup_existing", { target: `user:${existing.id}` });
    return OK;
  }
  const raw = randomToken();
  await issueToken("verify_email", email, raw, 24 * 3600);
  await sendEmail(email, signupConfirmEmail(config.appUrl, `${config.appUrl}/verify-email?token=${packLink(email, raw)}`));
  await audit("auth.signup_requested");
  return OK;
}

/**
 * Direct sign-up (config.simpleAuth): creates the account from email + password and
 * signs in straight away. No CAPTCHA and no emailed link, so the email stays unverified, and an
 * already-registered email gets "email_taken" (people need to know to sign in instead).
 */
export async function signUpDirect(input: { email: unknown; password: unknown; invite?: unknown }): Promise<AuthResult> {
  const email = normalizeEmail(input.email);
  if (!email) return fail("invalid_input");
  const password = typeof input.password === "string" ? input.password : "";
  if (passwordProblem(password)) return fail("weak_password");
  const ip = await clientIp();
  if (!(await ipLimit("signup", ip, 10, 3600))) return fail("rate_limited");
  if (!inviteAccepted(input.invite)) {
    await audit("auth.signup_invite_refused");
    return fail("invite_required");
  }

  const db = await getDb();
  const passwordHash = await hashPassword(password);
  const [u] = await db
    .insert(schema.users)
    .values({ email, passwordHash, ...(config.e2eAdminEmails.includes(email) ? { role: "admin" as const } : {}) })
    .onConflictDoNothing()
    .returning({ id: schema.users.id });
  if (!u) return fail("email_taken");
  await audit("auth.account_created", { actorId: u.id, target: `user:${u.id}`, metadata: { method: "email_direct" } });
  await startSession(u.id);
  // Welcome, with a link that confirms the address. A failed send doesn't undo the sign-up;
  // the profile page offers the link again.
  const raw = randomToken();
  await issueToken("confirm_email", email, raw, CONFIRM_EMAIL_TTL, { userId: u.id });
  await trySendEmail(email, welcomeEmail(config.appUrl, confirmLink(email, raw)), "welcome");
  return OK;
}

/**
 * The confirm page: creates the account with the password chosen there, and signs in. The
 * password is checked before the token is used up, so a weak one can be corrected and the link
 * still works.
 */
export async function verifyEmail(token: unknown, passwordInput: unknown): Promise<AuthResult> {
  const password = typeof passwordInput === "string" ? passwordInput : "";
  if (passwordProblem(password)) return fail("weak_password");
  const passwordHash = await hashPassword(password);
  const row = await consumeLinkToken("verify_email", token);
  if (!row) return fail("bad_token");
  const db = await getDb();
  const email = row.identifier;
  const [existing] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email)).limit(1);
  let userId = existing?.id;
  if (!userId) {
    const [u] = await db
      .insert(schema.users)
      .values({
        email,
        emailVerifiedAt: new Date(),
        passwordHash,
        ...(config.e2eAdminEmails.includes(email) ? { role: "admin" as const } : {}),
      })
      .onConflictDoNothing()
      .returning({ id: schema.users.id });
    userId = u?.id;
    if (!userId) {
      const [again] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email)).limit(1);
      userId = again?.id;
    }
    if (!userId) return fail("bad_token");
    await audit("auth.account_created", { actorId: userId, target: `user:${userId}`, metadata: { method: "email" } });
    // The address is confirmed by this very link, so the welcome needs no link of its own.
    await trySendEmail(email, welcomeEmail(config.appUrl, null), "welcome");
  }
  await startSession(userId);
  await audit("auth.email_verified", { actorId: userId });
  return OK;
}

export async function signInWithPassword(input: { email: unknown; password: unknown }): Promise<AuthResult> {
  const email = normalizeEmail(input.email);
  const password = typeof input.password === "string" ? input.password.slice(0, 200) : "";
  if (!email || !password) return fail("bad_credentials");
  const ip = await clientIp();
  if (!(await ipLimit("signin", ip, 30, 900)) || !(await rateLimit(`signin:email:${email}`, 8, 900))) return fail("rate_limited");

  const db = await getDb();
  const [u] = await db
    .select({ id: schema.users.id, hash: schema.users.passwordHash })
    .from(schema.users)
    .where(eq(schema.users.email, email))
    .limit(1);
  // Always run one scrypt so response time doesn't reveal whether the account exists.
  const ok = await verifyPassword(password, u?.hash ?? (await dummyPasswordHash()));
  if (!u || !u.hash || !ok) {
    await audit("auth.signin_failed", { target: u ? `user:${u.id}` : undefined });
    return fail("bad_credentials");
  }
  await startSession(u.id);
  await audit("auth.signin", { actorId: u.id, metadata: { method: "password" } });
  return OK;
}

export async function requestPasswordReset(input: { email: unknown; captcha: unknown }): Promise<AuthResult> {
  const email = normalizeEmail(input.email);
  if (!email) return fail("invalid_input");
  if (!(await verifyCaptcha(input.captcha))) return fail("captcha");
  const ip = await clientIp();
  if (!(await ipLimit("reset", ip, 10, 3600)) || !(await rateLimit(`reset:email:${email}`, 3, 3600))) return fail("rate_limited");
  const db = await getDb();
  const [u] = await db
    .select({ id: schema.users.id, verifiedAt: schema.users.emailVerifiedAt })
    .from(schema.users)
    .where(eq(schema.users.email, email))
    .limit(1);
  // Never to an address nobody has confirmed (fix list 2026-11-28 P1-8): with direct sign-up
  // (SIMPLE_AUTH) anyone can register someone else's email. Same answer either way (W11).
  if (u && !u.verifiedAt) await audit("auth.reset_refused_unverified", { target: `user:${u.id}` });
  if (u && u.verifiedAt) {
    const raw = randomToken();
    await issueToken("reset_password", email, raw, 3600, { userId: u.id });
    await sendEmail(email, resetPasswordEmail(config.appUrl, `${config.appUrl}/reset-password?token=${packLink(email, raw)}`));
    await audit("auth.reset_requested", { target: `user:${u.id}` });
  }
  return OK;
}

export async function resetPassword(input: { token: unknown; password: unknown }): Promise<AuthResult> {
  const password = typeof input.password === "string" ? input.password : "";
  if (passwordProblem(password)) return fail("weak_password");
  const row = await consumeLinkToken("reset_password", input.token);
  if (!row?.userId) return fail("bad_token");
  const db = await getDb();
  await db.update(schema.users).set({ passwordHash: await hashPassword(password) }).where(eq(schema.users.id, row.userId));
  await revokeAllSessions(row.userId);
  await startSession(row.userId);
  await audit("auth.password_reset", { actorId: row.userId });
  await trySendEmail(row.identifier, passwordChangedEmail(config.appUrl, new Date()), "password changed");
  return OK;
}

// ---------------------------------------------------------------- confirm the email of an existing account

/** 3 days: people sign up on the spot and open their inbox later. */
const CONFIRM_EMAIL_TTL = 3 * 24 * 3600;
const confirmLink = (email: string, raw: string) => `${config.appUrl}/confirm-email?token=${packLink(email, raw)}`;

export type ConfirmEmailRequest = "sent" | "already_confirmed" | "no_email" | "rate_limited";

/**
 * From the profile page: sends a link that confirms the signed-in account's email. Accounts
 * made by direct sign-up (SIMPLE_AUTH) start unconfirmed, and an unconfirmed address gets no
 * reset link and no alert emails (fix list 2026-11-28 P1-8). The token carries the user id
 * and the address it was sent to, so it confirms that address on that account only.
 */
export async function requestEmailConfirm(session: Session): Promise<ConfirmEmailRequest> {
  const db = await getDb();
  const [u] = await db
    .select({ email: schema.users.email, verifiedAt: schema.users.emailVerifiedAt })
    .from(schema.users)
    .where(eq(schema.users.id, session.userId))
    .limit(1);
  if (!u?.email) return "no_email";
  if (u.verifiedAt) return "already_confirmed";
  if (!(await rateLimit(`confirm-email:user:${session.userId}`, 3, 3600))) return "rate_limited";
  const raw = randomToken();
  await issueToken("confirm_email", u.email, raw, CONFIRM_EMAIL_TTL, { userId: session.userId });
  await sendEmail(u.email, confirmExistingEmail(config.appUrl, confirmLink(u.email, raw)));
  await audit("auth.email_confirm_requested", { actorId: session.userId });
  return "sent";
}

/**
 * The /confirm-email page's button (a POST, so link scanners can't use the token up). Needs no
 * session: the link may be opened on another device. Marks the address confirmed only if the
 * account still has that address.
 */
export async function confirmEmail(token: unknown): Promise<AuthResult> {
  const row = await consumeLinkToken("confirm_email", token);
  if (!row?.userId) return fail("bad_token");
  const db = await getDb();
  const [u] = await db
    .update(schema.users)
    .set({ emailVerifiedAt: new Date() })
    .where(and(eq(schema.users.id, row.userId), eq(schema.users.email, row.identifier), isNull(schema.users.emailVerifiedAt)))
    .returning({ id: schema.users.id });
  if (u) await audit("auth.email_verified", { actorId: u.id, metadata: { method: "confirm_link" } });
  return OK;
}

// ---------------------------------------------------------------- phone one-time code

export async function requestPhoneCode(input: { phone: unknown; captcha: unknown }): Promise<AuthResult & { phone?: string }> {
  const phone = normalizeNigerianPhone(input.phone);
  if (!phone) return fail("invalid_input");
  if (!(await verifyCaptcha(input.captcha, { costly: true }))) return fail("captcha");
  const ip = await clientIp();
  if (!(await ipLimit("otp", ip, 5, 3600)) || !(await rateLimit(`otp:phone:${phone}`, 3, 900))) return fail("rate_limited");
  const code = randomCode();
  await issueToken("phone_otp", phone, code, 600);
  await sendSms(phone, `Your NutriLens code is ${code}. It expires in 10 minutes. Never share it.`);
  await audit("auth.otp_requested");
  return { ok: true, phone };
}

export async function verifyPhoneCode(input: { phone: unknown; code: unknown }): Promise<AuthResult> {
  const phone = normalizeNigerianPhone(input.phone);
  const code = typeof input.code === "string" ? input.code.trim() : "";
  if (!phone || !/^\d{6}$/.test(code)) return fail("bad_code");
  const ip = await clientIp();
  if (!(await ipLimit("otpverify", ip, 20, 900))) return fail("rate_limited");

  const db = await getDb();
  const [row] = await db
    .select()
    .from(schema.authTokens)
    .where(and(eq(schema.authTokens.kind, "phone_otp"), eq(schema.authTokens.identifier, phone), isNull(schema.authTokens.usedAt), gt(schema.authTokens.expiresAt, new Date())))
    .orderBy(desc(schema.authTokens.createdAt))
    .limit(1);
  if (!row) return fail("bad_code");
  // Count the attempt BEFORE comparing, in one statement, so parallel guesses can't all read
  // "0 attempts so far" and get more than 5 tries at a 6-digit code.
  const [counted] = await db
    .update(schema.authTokens)
    .set({ attempts: sql`${schema.authTokens.attempts} + 1` })
    .where(and(eq(schema.authTokens.id, row.id), lt(schema.authTokens.attempts, 5), isNull(schema.authTokens.usedAt)))
    .returning({ id: schema.authTokens.id });
  if (!counted) return fail("bad_code");
  const expected = Buffer.from(row.tokenHash);
  const got = Buffer.from(tokenHash("phone_otp", phone, code));
  if (expected.length !== got.length || !timingSafeEqual(expected, got)) return fail("bad_code");
  // Single use, even if the right code arrives twice at once.
  const [used] = await db
    .update(schema.authTokens)
    .set({ usedAt: new Date() })
    .where(and(eq(schema.authTokens.id, row.id), isNull(schema.authTokens.usedAt)))
    .returning({ id: schema.authTokens.id });
  if (!used) return fail("bad_code");

  let [u] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.phone, phone)).limit(1);
  // Closed beta: a phone number can't create a new account (there is no invite field there).
  // Safe to say so: the caller has just proved they own the number.
  if (!u && betaInviteCodes().length) {
    await audit("auth.signup_invite_refused", { metadata: { method: "phone" } });
    return fail("invite_required");
  }
  if (!u) {
    [u] = await db.insert(schema.users).values({ phone, phoneVerifiedAt: new Date() }).returning({ id: schema.users.id });
    await audit("auth.account_created", { actorId: u!.id, target: `user:${u!.id}`, metadata: { method: "phone" } });
  }
  await startSession(u!.id);
  await audit("auth.signin", { actorId: u!.id, metadata: { method: "phone" } });
  return OK;
}

// ---------------------------------------------------------------- admin two-factor (TOTP)

export async function mfaStatus(session: Session): Promise<{ enabled: boolean; setup?: { secret: string; uri: string } }> {
  const db = await getDb();
  const [u] = await db
    .select({ email: schema.users.email, phone: schema.users.phone, enc: schema.users.mfaSecretEnc, enabled: schema.users.mfaEnabledAt })
    .from(schema.users)
    .where(eq(schema.users.id, session.userId))
    .limit(1);
  if (!u) return { enabled: false };
  if (u.enabled) return { enabled: true };
  let secret = u.enc ? decrypt(u.enc, config.dataKey, `mfa:${session.userId}`) : null;
  if (!secret) {
    secret = newTotpSecret();
    await db.update(schema.users).set({ mfaSecretEnc: encrypt(secret, config.dataKey, `mfa:${session.userId}`) }).where(eq(schema.users.id, session.userId));
  }
  return { enabled: false, setup: { secret, uri: otpauthUri(secret, u.email ?? u.phone ?? "account") } };
}

/**
 * Per-IP limit. With TRUST_PROXY=0 every client is "direct", so the limit would be one bucket for
 * the whole site and a single client could lock everyone out (re-audit S3): the per-email and
 * per-phone limits apply alone then.
 */
async function ipLimit(name: string, ip: string, limit: number, windowSec: number): Promise<boolean> {
  if (ip === "direct") return true;
  return rateLimit(`${name}:ip:${ip}`, limit, windowSec);
}

export async function verifyMfa(session: Session, code: unknown): Promise<AuthResult> {
  if (!(await rateLimit(`mfa:user:${session.userId}`, 10, 900))) return fail("rate_limited");
  const db = await getDb();
  const [u] = await db
    .select({ enc: schema.users.mfaSecretEnc, enabled: schema.users.mfaEnabledAt, last: schema.users.mfaLastStep })
    .from(schema.users)
    .where(eq(schema.users.id, session.userId))
    .limit(1);
  if (!u?.enc) return fail("bad_code");
  const step = verifyTotp(decrypt(u.enc, config.dataKey, `mfa:${session.userId}`), typeof code === "string" ? code.trim() : "", Date.now());
  // Replay protection: a code can be used once.
  if (step === null || (u.last !== null && step <= u.last)) {
    await audit("auth.mfa_failed", { actorId: session.userId });
    return fail("bad_code");
  }
  // One conditional write: two requests with the same code can't both pass (re-audit S7).
  const claimed = await db
    .update(schema.users)
    .set({ mfaLastStep: step, ...(u.enabled ? {} : { mfaEnabledAt: new Date() }) })
    .where(and(eq(schema.users.id, session.userId), or(isNull(schema.users.mfaLastStep), lt(schema.users.mfaLastStep, step))))
    .returning({ id: schema.users.id });
  if (!claimed.length) {
    await audit("auth.mfa_failed", { actorId: session.userId });
    return fail("bad_code");
  }
  await markSessionMfa(session.sessionId);
  await audit(u.enabled ? "auth.mfa_verified" : "auth.mfa_enabled", { actorId: session.userId });
  return OK;
}
