import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, desc, eq, migrate, schema, type DbHandle } from "@nutrilens/db";
import {
  confirmExistingEmail,
  escapeHtml,
  notificationEmail,
  passwordChangedEmail,
  renderEmail,
  resetPasswordEmail,
  signupConfirmEmail,
  signupExistingEmail,
  welcomeEmail,
} from "./email-templates";
import { hashPassword } from "./crypto";
import type { Session } from "./session";

/** Registration emails, mail templates and confirming the email of an existing account (2026-12-21). */

const APP = "https://nutrilens.test";

describe("templates", () => {
  const all = [
    signupConfirmEmail(APP, `${APP}/verify-email?token=abc.def`),
    signupExistingEmail(APP),
    welcomeEmail(APP, `${APP}/confirm-email?token=abc.def`),
    welcomeEmail(APP, null),
    confirmExistingEmail(APP, `${APP}/confirm-email?token=abc.def`),
    resetPasswordEmail(APP, `${APP}/reset-password?token=abc.def`),
    passwordChangedEmail(APP, new Date("2026-12-21T10:00:00Z")),
    notificationEmail(APP, "Your submission was approved", "Thanks: Indomie is now in the catalogue."),
  ];

  it("every email has a subject, an HTML part and a plain-text part with the same link", () => {
    for (const m of all) {
      expect(m.subject.length).toBeGreaterThan(5);
      expect(m.html).toMatch(/^<!DOCTYPE html>/);
      expect(m.text).not.toMatch(/<[a-z]/i);
      const links = [...m.html.matchAll(/href="([^"]+)"/g)].map((x) => x[1]!.replace(/&amp;/g, "&"));
      for (const l of links) expect(m.text).toContain(l);
    }
  });

  it("the link the person must open is in both parts", () => {
    const m = resetPasswordEmail(APP, `${APP}/reset-password?token=abc.def`);
    expect(m.text).toContain(`${APP}/reset-password?token=abc.def`);
    expect(m.html).toContain(`href="${APP}/reset-password?token=abc.def"`);
  });

  it("escapes everything put into the HTML", () => {
    const m = notificationEmail(APP, `<script>alert(1)</script>`, `Tom & "Jerry" <b>`);
    expect(m.html).not.toContain("<script>");
    expect(m.html).toContain("&lt;script&gt;");
    expect(m.html).toContain("Tom &amp; &quot;Jerry&quot; &lt;b&gt;");
    expect(escapeHtml(`'`)).toBe("&#39;");
  });

  it("drops a button whose link isn't http(s)", () => {
    const m = renderEmail("x", { preheader: "p", heading: "h", paragraphs: [], button: { label: "Go", url: "javascript:alert(1)" }, reason: "r" }, APP);
    expect(m.html).not.toContain("javascript:");
    expect(m.text).not.toContain("javascript:");
  });

  it("the welcome email asks to confirm only when there is a link", () => {
    expect(welcomeEmail(APP, `${APP}/confirm-email?token=t.k`).text).toContain("Confirm my email:");
    expect(welcomeEmail(APP, null).text).not.toContain("confirm");
  });
});

describe("with the database", () => {
  let h: DbHandle;
  let auth: typeof import("./auth");
  let settings: typeof import("./account-settings");
  let notifications: typeof import("./notifications");
  const session = (userId: string, sessionId = userId): Session => ({ sessionId, userId, role: "user", onboarded: true, mfaFresh: true });

  beforeAll(async () => {
    h = await connect();
    await migrate(h.db);
    (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
    auth = await import("./auth");
    settings = await import("./account-settings");
    notifications = await import("./notifications");
  }, 120_000);

  afterAll(async () => {
    await h?.close();
  });

  async function user(values: Partial<typeof schema.users.$inferInsert> = {}) {
    const [u] = await h.db
      .insert(schema.users)
      .values({ email: `u${Math.random().toString(36).slice(2)}@example.com`, ageConfirmedAt: new Date(), onboardedAt: new Date(), ...values })
      .returning();
    return u!;
  }
  const lastEmail = async (to: string) => {
    const [m] = await h.db.select().from(schema.outbox).where(eq(schema.outbox.to, to)).orderBy(desc(schema.outbox.id)).limit(1);
    return m;
  };
  const tokenIn = (body: string) => /\/confirm-email\?token=([A-Za-z0-9_\-.]+)/.exec(body)?.[1];
  const verifiedAt = async (id: string) => (await h.db.select().from(schema.users).where(eq(schema.users.id, id)))[0]!.emailVerifiedAt;

  it("an unconfirmed account gets a link that confirms its address", async () => {
    const u = await user();
    const s = session(u.id);
    expect((await settings.accountSecurity(s)).emailConfirmed).toBe(false);
    expect(await auth.requestEmailConfirm(s)).toBe("sent");
    const mail = (await lastEmail(u.email!))!;
    expect(mail.subject).toBe("Confirm your email for NutriLens");
    const token = tokenIn(mail.body)!;
    expect(token).toBeTruthy();

    expect(await auth.confirmEmail(token)).toEqual({ ok: true });
    expect(await verifiedAt(u.id)).toBeInstanceOf(Date);
    expect((await settings.accountSecurity(s)).emailConfirmed).toBe(true);
    // Single use, and nothing more to send.
    expect(await auth.confirmEmail(token)).toEqual({ ok: false, code: "bad_token" });
    expect(await auth.requestEmailConfirm(s)).toBe("already_confirmed");
  });

  it("only the newest link works, and a made-up one doesn't", async () => {
    const u = await user();
    const s = session(u.id);
    await auth.requestEmailConfirm(s);
    const first = tokenIn((await lastEmail(u.email!))!.body)!;
    await auth.requestEmailConfirm(s);
    const second = tokenIn((await lastEmail(u.email!))!.body)!;
    expect(await auth.confirmEmail(first)).toEqual({ ok: false, code: "bad_token" });
    expect(await auth.confirmEmail("bm9ib2R5.made-up")).toEqual({ ok: false, code: "bad_token" });
    expect(await verifiedAt(u.id)).toBeNull();
    expect(await auth.confirmEmail(second)).toEqual({ ok: true });
  });

  it("a confirm link can't sign anyone up or reset a password", async () => {
    const u = await user();
    await auth.requestEmailConfirm(session(u.id));
    const token = tokenIn((await lastEmail(u.email!))!.body)!;
    expect(await auth.resetPassword({ token, password: "a brand new password" })).toEqual({ ok: false, code: "bad_token" });
    expect(await auth.verifyEmail(token, "a brand new password")).toEqual({ ok: false, code: "bad_token" });
  });

  it("asking for links is rate limited per account", async () => {
    const s = session((await user()).id);
    for (let i = 0; i < 3; i++) expect(await auth.requestEmailConfirm(s)).toBe("sent");
    expect(await auth.requestEmailConfirm(s)).toBe("rate_limited");
  });

  it("a phone-only account has no email to confirm", async () => {
    const u = await user({ email: null, phone: "+2348030000777" });
    expect(await auth.requestEmailConfirm(session(u.id))).toBe("no_email");
  });

  it("changing the password sends a security notice to a confirmed address only", async () => {
    const confirmed = await user({ emailVerifiedAt: new Date(), passwordHash: await hashPassword("the old long password") });
    expect(await settings.changePassword(session(confirmed.id), { current: "the old long password", next: "a brand new password" })).toEqual({ ok: true });
    const notice = (await lastEmail(confirmed.email!))!;
    expect(notice.subject).toBe("Your NutriLens password was changed");
    expect(notice.body).toContain(`/forgot-password`);

    const unconfirmed = await user({ passwordHash: await hashPassword("the old long password") });
    expect(await settings.changePassword(session(unconfirmed.id), { current: "the old long password", next: "a brand new password" })).toEqual({ ok: true });
    expect(await lastEmail(unconfirmed.email!)).toBeUndefined();
  });

  it("notification emails keep a safety alert free of health details", () => {
    const m = notifications.emailFor({ kind: "safety_alert", body: "Contains sesame, which you avoid" }, "New result");
    expect(m.text).toContain(notifications.SAFETY_EMAIL_TEXT);
    expect(m.text + m.html).not.toMatch(/sesame/i);
  });
});
