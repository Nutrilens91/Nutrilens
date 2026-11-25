import { expect, test } from "@playwright/test";
import { totpAt } from "../src/server/crypto";
import { E2E_ADMIN_EMAIL } from "./constants";
import {
  AMAKA_NEEDS,
  client,
  createUser,
  lastMessage,
  linkToken,
  myScanIds,
  postForm,
  postJson,
  scan,
  uniqueEmail,
  uniquePhone,
} from "./helpers";

/** Phase 2: accounts, consent, health profile, privacy rights, sessions, roles. */

test.describe("accounts", () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== "desktop", "HTTP flows run once");
  });

  test("W11: sign-up and sign-in never reveal whether an email is registered", async ({ baseURL }) => {
    const existing = await createUser(baseURL!);
    const anon = await client(baseURL!);

    const again = await postForm(anon, baseURL!, "/api/auth/sign-up", { email: existing.email, password: "another long password" });
    const fresh = await postForm(anon, baseURL!, "/api/auth/sign-up", { email: uniqueEmail(), password: "another long password" });
    expect(again.headers()["location"]).toBe("/check-email");
    expect(fresh.headers()["location"]).toBe("/check-email");
    expect((await lastMessage(existing.email, /already have one/)).subject).toBe("You already have a NutriLens account");

    const wrongPw = await postForm(anon, baseURL!, "/api/auth/sign-in", { email: existing.email, password: "not the password" });
    const noUser = await postForm(anon, baseURL!, "/api/auth/sign-in", { email: uniqueEmail(), password: "not the password" });
    expect(wrongPw.headers()["location"]).toBe("/sign-in?e=bad_credentials");
    expect(noUser.headers()["location"]).toBe(wrongPw.headers()["location"]);

    const f1 = await postForm(anon, baseURL!, "/api/auth/forgot", { email: existing.email });
    const f2 = await postForm(anon, baseURL!, "/api/auth/forgot", { email: uniqueEmail() });
    expect(f1.headers()["location"]).toBe(f2.headers()["location"]);
  });

  test("sign-up hijack fails (S-01): the password is chosen by whoever opens the emailed link", async ({ baseURL }) => {
    const email = uniqueEmail("victim");
    const victim = await client(baseURL!);
    await postForm(victim, baseURL!, "/api/auth/sign-up", { email });
    const firstToken = linkToken((await lastMessage(email, /verify-email/)).body, "/verify-email");

    // The attacker signs up with the victim's address afterwards, sending a password of their
    // own: it is ignored, and their request only replaces the link in the victim's mailbox.
    const attacker = await client(baseURL!);
    await postForm(attacker, baseURL!, "/api/auth/sign-up", { email, password: "attacker chosen pw" });
    const newestToken = linkToken((await lastMessage(email, /verify-email/)).body, "/verify-email");
    expect(newestToken).not.toBe(firstToken);

    // The older link no longer works; the victim opens the newest one and chooses the password.
    expect((await postForm(attacker, baseURL!, "/api/auth/verify-email", { token: firstToken, password: "attacker chosen pw" })).headers()["location"]).toBe("/sign-in?e=bad_token");
    expect((await postForm(victim, baseURL!, "/api/auth/verify-email", { token: newestToken, password: "victim chosen password" })).headers()["location"]).toBe("/onboarding");

    const other = await client(baseURL!);
    expect((await postForm(other, baseURL!, "/api/auth/sign-in", { email, password: "attacker chosen pw" })).headers()["location"]).toBe("/sign-in?e=bad_credentials");
    expect((await postForm(other, baseURL!, "/api/auth/sign-in", { email, password: "victim chosen password" })).headers()["location"]).toBe("/home");
  });

  test("links are single-use, and weak passwords are refused", async ({ baseURL }) => {
    const anon = await client(baseURL!);
    const email = uniqueEmail();
    await postForm(anon, baseURL!, "/api/auth/sign-up", { email });
    const token = linkToken((await lastMessage(email, /verify-email/)).body, "/verify-email");
    // A weak or missing password is refused on the confirm page, and the link still works after.
    for (const password of ["short", "password123", ""]) {
      const weak = (await postForm(anon, baseURL!, "/api/auth/verify-email", { token, password })).headers()["location"]!;
      expect(weak.startsWith("/verify-email?")).toBe(true);
      expect(weak).toContain("e=weak_password");
    }
    const good = "a long test password";
    expect((await postForm(anon, baseURL!, "/api/auth/verify-email", { token, password: good })).headers()["location"]).toBe("/onboarding");
    const reuse = await client(baseURL!);
    expect((await postForm(reuse, baseURL!, "/api/auth/verify-email", { token, password: good })).headers()["location"]).toBe("/sign-in?e=bad_token");
    expect((await postForm(reuse, baseURL!, "/api/auth/verify-email", { token: "garbage.token", password: good })).headers()["location"]).toBe("/sign-in?e=bad_token");
  });

  test("password reset signs out every other session", async ({ baseURL }) => {
    const u = await createUser(baseURL!);
    const otherDevice = await client(baseURL!);
    await postForm(otherDevice, baseURL!, "/api/auth/sign-in", { email: u.email, password: u.password });
    expect((await otherDevice.get("/api/me")).status()).toBe(200);

    const anon = await client(baseURL!);
    await postForm(anon, baseURL!, "/api/auth/forgot", { email: u.email });
    const token = linkToken((await lastMessage(u.email, /reset-password/)).body, "/reset-password");
    expect((await postForm(anon, baseURL!, "/api/auth/reset", { token, password: "a brand new password" })).headers()["location"]).toBe("/home");

    expect((await u.ctx.get("/api/me")).status()).toBe(401);
    expect((await otherDevice.get("/api/me")).status()).toBe(401);
    expect((await anon.get("/api/me")).status()).toBe(200);
    const fresh = await client(baseURL!);
    expect((await postForm(fresh, baseURL!, "/api/auth/sign-in", { email: u.email, password: u.password })).headers()["location"]).toBe("/sign-in?e=bad_credentials");
    expect((await postForm(anon, baseURL!, "/api/auth/reset", { token, password: "yet another password" })).headers()["location"]).toBe("/forgot-password?e=bad_token");
  });

  test("phone code sign-in creates the account; 5 wrong codes lock the code", async ({ baseURL }) => {
    const phone = uniquePhone();
    const e164 = `+234${phone.slice(1)}`;
    const ctx = await client(baseURL!);
    expect((await postForm(ctx, baseURL!, "/api/auth/phone/request", { phone: "+44 7700 900123" })).headers()["location"]).toBe("/sign-in/phone?e=invalid_input");
    expect((await postForm(ctx, baseURL!, "/api/auth/phone/request", { phone })).headers()["location"]).toBe("/sign-in/phone/code");
    const code = /code is (\d{6})/.exec((await lastMessage(e164)).body)![1]!;
    expect((await postForm(ctx, baseURL!, "/api/auth/phone/verify", { code })).headers()["location"]).toBe("/home");
    expect((await ctx.get("/home", { maxRedirects: 0 })).headers()["location"]).toBe("/onboarding");

    // Lockout
    const ctx2 = await client(baseURL!);
    await postForm(ctx2, baseURL!, "/api/auth/phone/request", { phone });
    const code2 = /code is (\d{6})/.exec((await lastMessage(e164)).body)![1]!;
    const wrong = code2 === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) await postForm(ctx2, baseURL!, "/api/auth/phone/verify", { code: wrong });
    expect((await postForm(ctx2, baseURL!, "/api/auth/phone/verify", { code: code2 })).headers()["location"]).toBe("/sign-in/phone/code?e=bad_code");
  });

  test("rate limit: repeated failed sign-ins for one email are throttled", async ({ baseURL }) => {
    const u = await createUser(baseURL!);
    let last = "";
    for (let i = 0; i < 9; i++) {
      const ctx = await client(baseURL!); // a different IP each time: the per-email limit still applies
      last = (await postForm(ctx, baseURL!, "/api/auth/sign-in", { email: u.email, password: "wrong password!" })).headers()["location"]!;
    }
    expect(last).toBe("/sign-in?e=rate_limited");
  });

  test("onboarding requires 18+, and health needs require consent", async ({ baseURL }) => {
    const anon = await client(baseURL!);
    const email = uniqueEmail();
    await postForm(anon, baseURL!, "/api/auth/sign-up", { email });
    await postForm(anon, baseURL!, "/api/auth/verify-email", { token: linkToken((await lastMessage(email, /verify-email/)).body, "/verify-email"), password: "a long test password" });
    // Skipping straight to "finish" without the age check fails.
    expect((await postForm(anon, baseURL!, "/api/me/onboarding", {})).headers()["location"]).toBe("/onboarding?e=age");
    expect((await postForm(anon, baseURL!, "/api/me/age", {})).headers()["location"]).toBe("/onboarding?e=age");
    await postForm(anon, baseURL!, "/api/me/age", { adult: "yes" });
    // Consent box not ticked → refused.
    expect((await postForm(anon, baseURL!, "/api/me/consent", { action: "grant" })).headers()["location"]).toBe("/onboarding?e=consent");
    // No consent → needs can't be saved.
    expect((await postJson(anon, baseURL!, "/api/me/needs", AMAKA_NEEDS)).status()).toBe(403);
    await postForm(anon, baseURL!, "/api/me/consent", { action: "skip" });
    const me = await (await anon.get("/api/me")).json();
    expect(me.consent).toBe(false);
    expect(me.needs).toEqual({ conditions: [], sensitivities: [], customAvoid: [] });
    expect(await (await anon.get("/result/noodles")).text()).toContain("General assessment");
  });

  test("health needs: invalid input refused; withdrawing consent deletes them", async ({ baseURL }) => {
    const u = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    expect((await postJson(u.ctx, baseURL!, "/api/me/needs", { conditions: ["cancer"], sensitivities: [] })).status()).toBe(400);
    expect((await (await u.ctx.get("/api/me")).json()).needs.sensitivities).toEqual(AMAKA_NEEDS.sensitivities);

    expect((await postForm(u.ctx, baseURL!, "/api/me/consent", { action: "withdraw" })).headers()["location"]).toBe("/profile?m=consent_withdrawn");
    const me = await (await u.ctx.get("/api/me")).json();
    expect(me.consent).toBe(false);
    expect(me.needs.sensitivities).toEqual([]);
    // Granting again starts empty: the old data is gone, not hidden.
    await postForm(u.ctx, baseURL!, "/api/me/consent", { action: "grant", agree: "yes" });
    expect((await (await u.ctx.get("/api/me")).json()).needs.sensitivities).toEqual([]);
  });

  test("download my data (JSON + CSV) and delete my health data", async ({ baseURL }) => {
    const u = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    await scan(u.ctx, baseURL!, { productId: "noodles" });
    const res = await u.ctx.get("/api/me/export");
    expect(res.headers()["content-disposition"]).toMatch(/attachment; filename="nutrilens-data-/);
    expect(res.headers()["cache-control"]).toContain("no-store");
    const data = await res.json();
    expect(data.account.email).toBe(u.email);
    expect(data.healthNeeds.sensitivities).toEqual(AMAKA_NEEDS.sensitivities);
    expect(data.consents).toHaveLength(1);
    expect(data.scans.length).toBeGreaterThan(0);
    const csv = await u.ctx.get("/api/me/export?format=csv");
    expect(csv.headers()["content-type"]).toContain("text/csv");
    expect(await csv.text()).toContain("noodles");

    await postForm(u.ctx, baseURL!, "/api/me/health", {});
    expect((await (await u.ctx.get("/api/me")).json()).needs.sensitivities).toEqual([]);
  });

  test("sign out of all devices ends every session", async ({ baseURL }) => {
    const u = await createUser(baseURL!);
    const phone2 = await client(baseURL!);
    await postForm(phone2, baseURL!, "/api/auth/sign-in", { email: u.email, password: u.password });
    expect((await phone2.get("/api/me")).status()).toBe(200);
    expect((await postForm(u.ctx, baseURL!, "/api/auth/sign-out-all", {})).headers()["location"]).toBe("/sign-in?m=signed_out_all");
    expect((await phone2.get("/api/me")).status()).toBe(401);
    expect((await u.ctx.get("/api/me")).status()).toBe(401);
  });

  test("delete account removes everything and ends the session", async ({ baseURL }) => {
    const u = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    await scan(u.ctx, baseURL!, { productId: "malt" });
    expect((await myScanIds(u.ctx)).length).toBe(1);
    expect((await postForm(u.ctx, baseURL!, "/api/me/delete", { confirm: "delete" })).headers()["location"]).toBe("/profile?e=confirm_delete");
    expect((await postForm(u.ctx, baseURL!, "/api/me/delete", { confirm: "DELETE" })).headers()["location"]).toBe("/?m=account_deleted");
    expect((await u.ctx.get("/api/me")).status()).toBe(401);
    const again = await client(baseURL!);
    expect((await postForm(again, baseURL!, "/api/auth/sign-in", { email: u.email, password: u.password })).headers()["location"]).toBe("/sign-in?e=bad_credentials");
  });

  test("S5: staff pages need the role AND fresh two-step verification; codes can't be replayed", async ({ baseURL }) => {
    const user = await createUser(baseURL!);
    expect((await user.ctx.get("/admin", { maxRedirects: 0 })).headers()["location"]).toBe("/home");
    expect((await user.ctx.get("/mfa", { maxRedirects: 0 })).headers()["location"]).toBe("/home");

    const admin = await createUser(baseURL!, { email: E2E_ADMIN_EMAIL });
    expect((await admin.ctx.get("/admin", { maxRedirects: 0 })).headers()["location"]).toBe("/mfa");
    const page = await (await admin.ctx.get("/mfa")).text();
    const secret = /secret=([A-Z2-7]+)/.exec(page)![1]!;
    expect((await postForm(admin.ctx, baseURL!, "/api/mfa/verify", { code: "000000" })).headers()["location"]).toBe("/mfa?e=bad_code");
    const code = totpAt(secret, Math.floor(Date.now() / 30000));
    expect((await postForm(admin.ctx, baseURL!, "/api/mfa/verify", { code })).headers()["location"]).toBe("/admin");
    expect((await admin.ctx.get("/admin")).status()).toBe(200);

    // A second device must verify again, and the same code can't be reused.
    const second = await client(baseURL!);
    await postForm(second, baseURL!, "/api/auth/sign-in", { email: admin.email, password: admin.password });
    expect((await second.get("/admin", { maxRedirects: 0 })).headers()["location"]).toBe("/mfa");
    expect((await postForm(second, baseURL!, "/api/mfa/verify", { code })).headers()["location"]).toBe("/mfa?e=bad_code");
  });
});
