import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_RULES, type HealthNeeds } from "@nutrilens/rules";
import { connect, eq, migrate, schema, sql, type DbHandle } from "@nutrilens/db";
import type { Session } from "./session";

/**
 * Phase 6 exit criterion (H15): changing a lexicon entry and publishing the rules alerts the
 * people affected, and only them, without any health data in the alert or the email.
 * Runs the real flow against an in-memory Postgres (PGlite): publishRules → queued job →
 * reassess batch → notification + email copy.
 */

process.env.JOBS_INLINE = "0"; // we run the queue ourselves, deterministically

let h: DbHandle;
let mod: {
  config: typeof import("./config").config;
  crypto: typeof import("./crypto");
  catalogue: typeof import("./catalogue");
  dal: typeof import("./dal");
  jobs: typeof import("./jobs");
  rules: typeof import("./rules-store");
  reassess: typeof import("./reassess");
  notifications: typeof import("./notifications");
};

const SESAME: HealthNeeds = { conditions: [], sensitivities: ["sesame"], customAvoid: [] };
const DIABETES: HealthNeeds = { conditions: ["diabetes"], sensitivities: [], customAvoid: [] };

const session = (userId: string, role: Session["role"] = "user"): Session => ({ sessionId: userId, userId, role, onboarded: true, mfaFresh: true });

async function user(email: string, opts: { needs?: HealthNeeds; role?: Session["role"]; notifyEmail?: boolean; emailVerified?: boolean } = {}) {
  const [u] = await h.db
    .insert(schema.users)
    .values({
      email,
      role: opts.role ?? "user",
      onboardedAt: new Date(),
      ageConfirmedAt: new Date(),
      notifyEmail: opts.notifyEmail ?? true,
      // Email copies only go to a confirmed address (fix list 2026-11-28 P1-8).
      emailVerifiedAt: opts.emailVerified === false ? null : new Date(),
    })
    .returning();
  const s = session(u!.id, opts.role);
  if (opts.needs) {
    await mod.dal.grantConsent(s);
    expect(await mod.dal.saveMyNeeds(s, opts.needs)).toBe("saved");
  }
  return s;
}

async function save(s: Session, productId: string) {
  await h.db.execute(sql`INSERT INTO saved_products (user_id, product_id) VALUES (${s.userId}::uuid, ${productId})`);
}

async function ate(s: Session, productId: string, daysAgo: number) {
  const at = new Date(Date.now() - daysAgo * 86_400_000).toISOString();
  await h.db.execute(sql`INSERT INTO consumption_logs (user_id, product_id, quantity, eaten_at) VALUES (${s.userId}::uuid, ${productId}, 70, ${at}::timestamptz)`);
}

async function alertsFor(s: Session) {
  return h.db.select().from(schema.notifications).where(eq(schema.notifications.userId, s.userId));
}

async function emailsTo(email: string) {
  return h.db.select().from(schema.outbox).where(eq(schema.outbox.to, email));
}

let alice: Session; // sesame allergy, saved noodlesC
let bob: Session; // diabetes only, saved noodlesC
let carol: Session; // sesame allergy, only scanned it (not saved, not eaten)
let dave: Session; // sesame allergy, ate it 40 days ago
let erin: Session; // sesame allergy, ate it 2 days ago, email copies off
let fola: Session; // sesame allergy, saved it, no stored result at all
let adminA: Session;
let adminB: Session;

beforeAll(async () => {
  h = await connect();
  await migrate(h.db);
  (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
  mod = {
    config: (await import("./config")).config,
    crypto: await import("./crypto"),
    catalogue: await import("./catalogue"),
    dal: await import("./dal"),
    jobs: await import("./jobs"),
    rules: await import("./rules-store"),
    reassess: await import("./reassess"),
    notifications: await import("./notifications"),
  };
  await mod.catalogue.seedDemoCatalogue(h.db);

  alice = await user("alice@example.com", { needs: SESAME });
  bob = await user("bob@example.com", { needs: DIABETES });
  carol = await user("carol@example.com", { needs: SESAME });
  dave = await user("dave@example.com", { needs: SESAME });
  erin = await user("erin@example.com", { needs: SESAME, notifyEmail: false });
  // Signed up directly (SIMPLE_AUTH): the address was never confirmed.
  fola = await user("fola@example.com", { needs: SESAME, emailVerified: false });
  adminA = await user("rules-a@example.com", { role: "admin" });
  adminB = await user("rules-b@example.com", { role: "admin" });

  // Stored results from before the change (what each person last saw).
  for (const s of [alice, bob, carol, dave, erin]) await mod.dal.createScan(s, "noodlesC", "search");
  await save(alice, "noodlesC");
  await save(bob, "noodlesC");
  await save(fola, "noodlesC");
  await ate(dave, "noodlesC", 40);
  await ate(erin, "noodlesC", 2);
}, 60_000);

afterAll(async () => h?.close());

describe("safety alert rules (pure)", () => {
  it("alerts only when the result becomes stricter and reaches Caution or Not suitable", async () => {
    const { isNewWarning } = await import("./reassess");
    expect(isNewWarning("scored", "not_suitable")).toBe(true);
    expect(isNewWarning("insufficient", "caution")).toBe(true);
    expect(isNewWarning("caution", "not_suitable")).toBe(true);
    expect(isNewWarning(null, "caution")).toBe(true);
    expect(isNewWarning("not_suitable", "not_suitable")).toBe(false);
    expect(isNewWarning("not_suitable", "caution")).toBe(false);
    expect(isNewWarning("caution", "caution")).toBe(false);
    expect(isNewWarning("scored", "insufficient")).toBe(false);
    expect(isNewWarning("caution", "scored")).toBe(false);
  });

  it("alerts when a product someone relied on can no longer be checked for their allergies (audit M7)", async () => {
    const { isNewWarning } = await import("./reassess");
    // Was silent: "Not enough data" counted like a plain score.
    expect(isNewWarning("scored", { status: "insufficient", unchecked: true })).toBe(true);
    expect(isNewWarning({ status: "scored", unchecked: false }, { status: "insufficient", unchecked: true })).toBe(true);
    expect(isNewWarning(null, { status: "insufficient", unchecked: true })).toBe(true);
    // Once only, and never for data gaps that don't affect the allergy checks.
    expect(isNewWarning({ status: "insufficient", unchecked: true }, { status: "insufficient", unchecked: true })).toBe(false);
    expect(isNewWarning("scored", { status: "insufficient", unchecked: false })).toBe(false);
    // Stricter still alerts on top of unchecked.
    expect(isNewWarning({ status: "insufficient", unchecked: true }, { status: "not_suitable", unchecked: true })).toBe(true);
    expect(isNewWarning({ status: "insufficient", unchecked: true }, "caution")).toBe(false);
  });

  it("notification links stay inside the app", async () => {
    const { safeHref } = await import("./notifications");
    expect(safeHref("/result/noodlesC")).toBe("/result/noodlesC");
    expect(safeHref("//evil.example")).toBeNull();
    expect(safeHref("/\\evil.example")).toBeNull();
    expect(safeHref("https://evil.example")).toBeNull();
    expect(safeHref("javascript:alert(1)")).toBeNull();
  });
});

describe("H15 EXIT: a lexicon change, once published, alerts the affected people", () => {
  it("nothing to say before the change", async () => {
    const r = await mod.reassess.reassessAll();
    expect(r.alerts).toBe(0);
    // Alice, Bob and Fola saved it; Erin ate it recently. Carol only scanned it; Dave ate it 40 days ago.
    expect(r.users).toBe(4);
  }, 30_000);

  it("publishing 'spices' as a sesame word queues a re-check that alerts saved and recently eaten products", async () => {
    const cfg = JSON.parse(JSON.stringify(DEFAULT_RULES));
    cfg.lexicons.sesame.terms = [...cfg.lexicons.sesame.terms, "spices"];
    const draft = await mod.rules.saveDraft(adminA, cfg, "Test: treat spices as sesame.");
    expect(draft.ok).toBe(true);
    if (!draft.ok) return;
    expect(await mod.rules.publishRules(adminB, draft.id)).toEqual({ ok: true });
    const queued = (await h.db.execute(sql`SELECT count(*)::int AS n FROM jobs WHERE kind = 'reassess.batch' AND status = 'queued'`)) as unknown as {
      rows: { n: number }[];
    };
    expect(queued.rows[0]!.n).toBe(1);

    await mod.jobs.runPending();

    const rules = await mod.rules.loadPublishedRules();
    const product = (await mod.catalogue.getProduct("noodlesC"))!;
    for (const s of [alice, erin, fola]) {
      const list = await alertsFor(s);
      expect(list).toHaveLength(1);
      const a = list[0]!;
      expect(a.kind).toBe("safety_alert");
      expect(a.href).toBe("/result/noodlesC");
      expect(a.dedupeKey).toBe(`safety:noodlesC:${product.versionId}:${rules.version}+${DEFAULT_RULES.version}:s2`);
      // No health data: not the allergen, not the matched word.
      expect(`${a.title} ${a.body}`).not.toMatch(/sesame|spice|allerg|not suitable|caution/i);
    }
    // Diabetes only: the sesame word doesn't change anything. Carol only scanned it; Dave ate it too long ago.
    for (const s of [bob, carol, dave]) expect(await alertsFor(s)).toHaveLength(0);
  }, 60_000);

  it("emails a copy without health data, unless the person turned email off", async () => {
    const mails = await emailsTo("alice@example.com");
    expect(mails).toHaveLength(1);
    expect(mails[0]!.body).toContain(mod.notifications.SAFETY_EMAIL_TEXT);
    expect(`${mails[0]!.subject} ${mails[0]!.body}`).not.toMatch(/sesame|spice|allerg|noodle|not suitable|caution/i);
    expect(await emailsTo("erin@example.com")).toHaveLength(0);
    expect(await emailsTo("bob@example.com")).toHaveLength(0);
    // Fola's address was never confirmed: the alert is in the app only (fix list 2026-11-28 P1-8).
    expect(await alertsFor(fola)).toHaveLength(1);
    expect(await emailsTo("fola@example.com")).toHaveLength(0);
  });

  it("tells each person once: the nightly run doesn't repeat it", async () => {
    await mod.reassess.runNightlyReassess("2026-11-17");
    const again = await mod.reassess.reassessAll();
    expect(again.alerts).toBe(0);
    for (const s of [alice, erin, fola]) expect(await alertsFor(s)).toHaveLength(1);
  }, 30_000);

  it("a person who has already seen the new result isn't alerted for it", async () => {
    const gina = await user("gina@example.com", { needs: SESAME });
    await mod.dal.createScan(gina, "noodlesC", "search"); // made after the change: already Not suitable
    await save(gina, "noodlesC");
    const r = await mod.reassess.reassessAll();
    expect(r.alerts).toBe(0);
    expect(await alertsFor(gina)).toHaveLength(0);
  }, 30_000);

  it("a product change only re-checks that product", async () => {
    const hal = await user("hal@example.com", { needs: SESAME });
    await save(hal, "noodlesC");
    await save(hal, "noodles");
    const r = await mod.reassess.reassessAll({ productIds: ["noodles"] });
    expect(r.checked).toBe(1);
    const list = await alertsFor(hal);
    expect(list.map((x) => x.href)).toEqual(["/result/noodles"]);
  }, 30_000);

  it("the inbox: unread count, mark one read, mark all read; nobody else's", async () => {
    expect(await mod.notifications.unreadCount(alice)).toBe(1);
    const [mine] = await mod.notifications.listMyNotifications(alice);
    // Bob can't mark Alice's notification (row-level security matches nothing).
    await mod.notifications.markRead(bob, mine!.id);
    expect(await mod.notifications.unreadCount(alice)).toBe(1);
    expect(await mod.notifications.listMyNotifications(bob)).toHaveLength(0);
    await mod.notifications.markRead(alice, mine!.id);
    expect(await mod.notifications.unreadCount(alice)).toBe(0);
    await mod.notifications.markRead(erin, "all");
    expect(await mod.notifications.unreadCount(erin)).toBe(0);
  });

  it("the email preference switches email copies off and on", async () => {
    expect(await mod.notifications.getNotifyEmail(bob)).toBe(true);
    await mod.notifications.setNotifyEmail(bob, false);
    expect(await mod.notifications.getNotifyEmail(bob)).toBe(false);
    expect(await mod.notifications.notify(bob.userId, { kind: "submission_decision", title: "T", body: "B", href: "/submissions", dedupeKey: "x" })).toBe(true);
    expect(await mod.notifications.notify(bob.userId, { kind: "submission_decision", title: "T", body: "B", href: "/submissions", dedupeKey: "x" })).toBe(false);
    expect(await emailsTo("bob@example.com")).toHaveLength(0);
    await mod.notifications.setNotifyEmail(bob, true);
    await mod.notifications.notify(bob.userId, { kind: "submission_decision", title: "Thanks", body: "Approved.", href: "/submissions" });
    expect(await emailsTo("bob@example.com")).toHaveLength(1);
  });
});

describe("re-audit H2: an alert is sent again when the product gets worse", () => {
  it("Caution, then Not suitable: two alerts, and neither is repeated", async () => {
    const LUPIN: HealthNeeds = { conditions: [], sensitivities: ["lupin"], customAvoid: [] };
    const ivy = await user("ivy@example.com", { needs: LUPIN });
    await mod.dal.createScan(ivy, "noodles", "search"); // scored: nothing in it is lupin
    await save(ivy, "noodles");
    const base = await mod.rules.loadPublishedRules();
    const withLupin = (field: "terms" | "possible") => ({
      ...base,
      lexicons: { ...base.lexicons, lupin: { ...base.lexicons.lupin, [field]: [...base.lexicons.lupin[field], "salt"] } },
    });
    const only = { productIds: ["noodles"] };

    expect((await mod.reassess.reassessAll(only, { rules: base })).alerts).toBe(0);
    await mod.reassess.reassessAll(only, { rules: withLupin("possible") }); // Caution
    expect(await alertsFor(ivy)).toHaveLength(1);
    await mod.reassess.reassessAll(only, { rules: withLupin("possible") });
    expect(await alertsFor(ivy)).toHaveLength(1);

    await mod.reassess.reassessAll(only, { rules: withLupin("terms") }); // Not suitable (was: no alert)
    const list = await alertsFor(ivy);
    expect(list.map((a) => a.dedupeKey?.slice(-3)).sort()).toEqual([":s1", ":s2"]);
    await mod.reassess.reassessAll(only, { rules: withLupin("terms") });
    expect(await alertsFor(ivy)).toHaveLength(2);
  }, 60_000);
});
