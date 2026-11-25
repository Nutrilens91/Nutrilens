import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, eq, migrate, schema, withSystem, type DbHandle } from "@nutrilens/db";
import type { Session } from "./session";

/** Users and roles (plan A6): who may change what, and what each change does. */

process.env.JOBS_INLINE = "0";

let h: DbHandle;
let ua: typeof import("./users-admin");

const session = (userId: string, role: Session["role"]): Session => ({ sessionId: userId, userId, role, onboarded: true, mfaFresh: true });

async function person(email: string | null, role: Session["role"] = "user", opts: { verified?: boolean; phone?: string } = {}) {
  const [u] = await h.db
    .insert(schema.users)
    .values({ email, phone: opts.phone ?? null, role, emailVerifiedAt: opts.verified === false ? null : new Date(), onboardedAt: new Date(), ageConfirmedAt: new Date() })
    .returning();
  return session(u!.id, role);
}

async function signIn(s: Session) {
  await h.db.insert(schema.sessions).values({ userId: s.userId, expiresAt: new Date(Date.now() + 86_400_000) });
}
const liveSessions = async (s: Session) => (await h.db.select().from(schema.sessions).where(eq(schema.sessions.userId, s.userId))).filter((x) => !x.revokedAt).length;
const roleOf = async (s: Session) => (await h.db.select().from(schema.users).where(eq(schema.users.id, s.userId)))[0]!.role;
const NO_FILTER: ReturnType<typeof import("./users-admin").parseUserFilters> = { q: "", role: null, suspended: false, before: null };

let boss: Session;
let reviewer: Session;
let shopper: Session;

beforeAll(async () => {
  h = await connect();
  await migrate(h.db);
  (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
  ua = await import("./users-admin");
  boss = await person("boss@example.com", "admin");
  reviewer = await person("rita.reviewer@example.com", "reviewer");
  shopper = await person("ada@example.com", "user", { phone: "+2348012345678" });
}, 60_000);

afterAll(async () => h?.close());

describe("only admins", () => {
  it("reviewers and shoppers get nothing and change nothing", async () => {
    for (const s of [reviewer, shopper]) {
      expect(await ua.listUsers(s, NO_FILTER)).toBeNull();
      expect(await ua.getUserForAdmin(s, boss.userId)).toBeNull();
      expect(await ua.setUserRole(s, shopper.userId, "admin", "because")).toMatchObject({ ok: false });
      expect(await ua.resetUserMfa(s, boss.userId, "because")).toMatchObject({ ok: false });
      expect(await ua.signOutUserEverywhere(s, boss.userId)).toMatchObject({ ok: false });
    }
    expect(await roleOf(shopper)).toBe("user");
  });
});

describe("search", () => {
  const emails = async (f: Partial<typeof NO_FILTER>) => (await ua.listUsers(boss, { ...NO_FILTER, ...f }))!.items.map((u) => u.email);

  it("finds by part of an email, a phone number (local or international form), an id, and filters by role", async () => {
    expect(await emails({ q: "rita" })).toEqual(["rita.reviewer@example.com"]);
    expect(await emails({ q: "08012345678" })).toEqual(["ada@example.com"]);
    expect(await emails({ q: "+2348012345678" })).toEqual(["ada@example.com"]);
    expect(await emails({ q: boss.userId })).toEqual(["boss@example.com"]);
    expect(await emails({ role: "reviewer" })).toEqual(["rita.reviewer@example.com"]);
    // LIKE wildcards are literal.
    expect(await emails({ q: "%" })).toEqual([]);
  });

  it("pages without skipping or repeating", async () => {
    for (let i = 0; i < 5; i++) await person(`page${i}@example.com`);
    const seen: string[] = [];
    let before: string | null = null;
    do {
      const p: { items: { id: string }[]; next: string | null } = (await ua.listUsers(boss, { ...NO_FILTER, before }, 3))!;
      seen.push(...p.items.map((u) => u.id));
      before = p.next;
    } while (before);
    expect(seen.length).toBe(new Set(seen).size);
    expect(seen.length).toBe((await h.db.select().from(schema.users)).length);
  });

  it("ignores junk filters", () => {
    expect(ua.parseUserFilters({ role: "superuser", before: "x; drop", q: ["a", "b"] })).toEqual(NO_FILTER);
  });
});

describe("changing roles", () => {
  it("needs a reason, never applies to yourself, and staff need a verified account", async () => {
    expect(await ua.setUserRole(boss, shopper.userId, "reviewer", "")).toMatchObject({ ok: false, error: expect.stringMatching(/reason/) });
    expect(await ua.setUserRole(boss, boss.userId, "user", "stepping down")).toMatchObject({ ok: false, error: expect.stringMatching(/own role/) });
    expect(await ua.setUserRole(boss, shopper.userId, "owner", "why not")).toMatchObject({ ok: false });
    const unverified = await person("new@example.com", "user", { verified: false });
    expect(await ua.setUserRole(boss, unverified.userId, "reviewer", "new hire")).toMatchObject({ ok: false, error: expect.stringMatching(/verified/) });
    expect(await roleOf(unverified)).toBe("user");
  });

  it("promotes, and audits who, from, to and why", async () => {
    const r = await ua.setUserRole(boss, shopper.userId, "reviewer", "joined the review team");
    expect(r.ok).toBe(true);
    expect(await roleOf(shopper)).toBe("reviewer");
    const [a] = await h.db.select().from(schema.auditLog).where(eq(schema.auditLog.target, `user:${shopper.userId}`));
    expect(a).toMatchObject({ action: "role.set", actorId: boss.userId, metadata: { from: "user", role: "reviewer", reason: "joined the review team", via: "admin" } });
  });

  it("removing a staff role releases their claims and signs them out", async () => {
    await signIn(reviewer);
    const [sub] = await withSystem(h.db, (tx) =>
      tx.insert(schema.submissions).values({ userId: shopper.userId, status: "submitted", claimedBy: reviewer.userId, claimedUntil: new Date(Date.now() + 600_000) }).returning(),
    );
    expect((await ua.getUserForAdmin(boss, reviewer.userId))!.openClaims).toBe(1);
    expect((await ua.setUserRole(boss, reviewer.userId, "user", "left the team")).ok).toBe(true);
    expect(await roleOf(reviewer)).toBe("user");
    expect(await liveSessions(reviewer)).toBe(0);
    const [after] = await withSystem(h.db, (tx) => tx.select().from(schema.submissions).where(eq(schema.submissions.id, sub!.id)));
    expect(after!.claimedBy).toBeNull();
  });

  it("there is always an admin, even when two admins demote each other at once", async () => {
    const second = await person("second.admin@example.com", "admin");
    const [a, b] = await Promise.all([ua.setUserRole(boss, second.userId, "user", "swap"), ua.setUserRole(second, boss.userId, "user", "swap")]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    const admins = await h.db.select().from(schema.users).where(eq(schema.users.role, "admin"));
    expect(admins).toHaveLength(1);
    // The one left can't be demoted: nobody else is an admin, and nobody can change their own role.
    const last = session(admins[0]!.id, "admin");
    expect(await ua.setUserRole(last, last.userId, "user", "leaving")).toMatchObject({ ok: false });
  });

  it("the last admin is refused even when the request comes from a stale admin session", async () => {
    const admins = await h.db.select().from(schema.users).where(eq(schema.users.role, "admin"));
    const formerAdmin = (await h.db.select().from(schema.users).where(eq(schema.users.email, "second.admin@example.com")))[0]!;
    const demotedOne = admins[0]!.id === formerAdmin.id ? boss : session(formerAdmin.id, "admin");
    // A session object that still says "admin" for someone the database now has as a shopper:
    // the database check on the target still keeps one admin.
    expect(await ua.setUserRole(demotedOne, admins[0]!.id, "user", "takeover")).toMatchObject({ ok: false, error: expect.stringMatching(/only admin/) });
  });
});

describe("security actions", () => {
  it("reset two-step verification clears it and ends every session", async () => {
    const admin = session((await h.db.select().from(schema.users).where(eq(schema.users.role, "admin")))[0]!.id, "admin");
    const staff = await person("phone.lost@example.com", "reviewer");
    await h.db.update(schema.users).set({ mfaSecretEnc: "v1:x:y:z", mfaEnabledAt: new Date(), mfaLastStep: 123 }).where(eq(schema.users.id, staff.userId));
    await signIn(staff);
    expect(await ua.resetUserMfa(admin, staff.userId, "")).toMatchObject({ ok: false });
    expect((await ua.resetUserMfa(admin, staff.userId, "lost phone, confirmed on a call")).ok).toBe(true);
    const [u] = await h.db.select().from(schema.users).where(eq(schema.users.id, staff.userId));
    expect(u).toMatchObject({ mfaSecretEnc: null, mfaEnabledAt: null, mfaLastStep: null });
    expect(await liveSessions(staff)).toBe(0);
    expect(await ua.resetUserMfa(admin, admin.userId, "my own")).toMatchObject({ ok: false });
  });

  it("sign out everywhere", async () => {
    const admin = session((await h.db.select().from(schema.users).where(eq(schema.users.role, "admin")))[0]!.id, "admin");
    const s = await person("many.devices@example.com");
    await signIn(s);
    await signIn(s);
    expect((await ua.getUserForAdmin(admin, s.userId))!.activeSessions).toBe(2);
    expect((await ua.signOutUserEverywhere(admin, s.userId)).ok).toBe(true);
    expect(await liveSessions(s)).toBe(0);
    expect(await ua.signOutUserEverywhere(admin, "00000000-0000-0000-0000-000000000000")).toMatchObject({ ok: false });
  });

  it("the account view has account fields and history, and nothing about health", async () => {
    const admin = session((await h.db.select().from(schema.users).where(eq(schema.users.role, "admin")))[0]!.id, "admin");
    const d = (await ua.getUserForAdmin(admin, shopper.userId))!;
    for (const k of Object.keys(d)) expect(k).not.toMatch(/need|health|consent|condition|allerg/i);
    expect(d.history.some((x) => x.action === "role.set")).toBe(true);
  });
});
