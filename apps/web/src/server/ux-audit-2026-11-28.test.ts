import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, desc, eq, migrate, schema, type DbHandle } from "@nutrilens/db";
import { defaultHistoryTab, historyTabParam } from "@/lib/history-tabs";
import { formatNutrient, summariseIntake } from "@/lib/intake-view";
import { errorMessage } from "@/lib/messages";
import { labelMatches, needsChips, oneDiabetes, withDiabetes } from "@/lib/needs-view";
import { hashPassword, verifyPassword } from "./crypto";
import type { Session } from "./session";
import { diabetesConflict, needsFromFormEntries, parseNeeds, parseNeedsForSave, readStoredNeeds, UNREADABLE_NEED } from "./validate";

/** UX, content and accessibility audit, 2026-11-28. */

const NOW = new Date("2026-11-28T12:00:00Z");
const DAY = 86_400_000;

describe("2: type 1, type 2 and prediabetes are one choice", () => {
  it("the server refuses a save with more than one of them", () => {
    expect(diabetesConflict(["diabetes", "prediabetes"])).toBe(true);
    expect(diabetesConflict(["diabetes_t1", "hypertension", "diabetes"])).toBe(true);
    expect(diabetesConflict(["diabetes", "diabetes"])).toBe(false);
    expect(diabetesConflict(["prediabetes", "hypertension"])).toBe(false);
    expect(parseNeedsForSave({ conditions: ["diabetes_t1", "prediabetes"], sensitivities: [] })).toBe("conflict");
    expect(parseNeedsForSave({ conditions: ["cancer"], sensitivities: [] })).toBe("invalid");
    expect(parseNeedsForSave({ conditions: ["diabetes_t1", "hypertension"], sensitivities: ["peanut"] })).toEqual({
      conditions: ["diabetes_t1", "hypertension"],
      sensitivities: ["peanut"],
      customAvoid: [],
    });
  });

  it("a profile saved before the rule still reads back as it was, not as unreadable", () => {
    const old = { conditions: ["diabetes", "prediabetes"], sensitivities: ["milk"], customAvoid: [] };
    expect(parseNeeds(old)).not.toBeNull();
    expect(readStoredNeeds(old).sensitivities).not.toContain(UNREADABLE_NEED);
  });

  it("the editor keeps the first saved option and says which were dropped", () => {
    expect(oneDiabetes(["hypertension", "prediabetes", "diabetes_t1"])).toEqual({
      conditions: ["hypertension", "prediabetes"],
      kept: "prediabetes",
      dropped: ["diabetes_t1"],
    });
    expect(oneDiabetes(["weight"])).toEqual({ conditions: ["weight"], kept: null, dropped: [] });
    expect(withDiabetes(["hypertension", "diabetes"], "diabetes_t1")).toEqual(["hypertension", "diabetes_t1"]);
    expect(withDiabetes(["hypertension", "diabetes"], "")).toEqual(["hypertension"]);
    expect(withDiabetes(["hypertension"], "not_a_condition")).toEqual(["hypertension"]);
  });

  it("the no-JavaScript Finish form is read from the editor's own fields", () => {
    const form: [string, string][] = [
      ["needsForm", "1"],
      ["condition", "hypertension"],
      ["diabetes", ""],
      ["allergy", "peanut"],
      ["intolerance", "lactose"],
      ["other", "water"],
      ["customAvoid", "ugu, , bitter leaf"],
    ];
    expect(needsFromFormEntries(form)).toEqual({ conditions: ["hypertension"], sensitivities: ["peanut", "lactose", "water"], customAvoid: ["ugu", "bitter leaf"] });
    const picked = needsFromFormEntries([["diabetes", "prediabetes"]]);
    expect(parseNeedsForSave(picked)).toEqual({ conditions: ["prediabetes"], sensitivities: [], customAvoid: [] });
    // A hand-made form can't sneak in a second one as a checkbox.
    expect(parseNeedsForSave(needsFromFormEntries([["condition", "diabetes"], ["diabetes", "diabetes_t1"]]))).toBe("conflict");
  });
});

describe("3: the onboarding search filters by visible label", () => {
  it("matches every typed word, ignoring case and accents", () => {
    expect(labelMatches("High blood pressure", "pressure")).toBe(true);
    expect(labelMatches("High blood pressure", "BLOOD high")).toBe(true);
    expect(labelMatches("Peanut / groundnut", "groundnut")).toBe(true);
    expect(labelMatches("Café au lait", "cafe")).toBe(true);
    expect(labelMatches("Gout or high uric acid", "peanut")).toBe(false);
    expect(labelMatches("Anything", "   ")).toBe(true);
  });
});

describe("5: phone sign-in says what number is expected", () => {
  it("has the specific message", () => {
    expect(errorMessage("bad_phone")).toBe("Enter an 11-digit Nigerian number, e.g. 0803 123 4567.");
  });
});

describe("8: Home lists the saved needs", () => {
  it("conditions, then allergies and intolerances (short names), then own words", () => {
    expect(needsChips({ conditions: ["hypertension", "diabetes"], sensitivities: ["peanut", "tree_nuts", "phenylalanine"], customAvoid: ["ugu"] })).toEqual([
      "High blood pressure",
      "Diabetes",
      "Peanut / groundnut",
      "Tree nuts",
      "Phenylketonuria (PKU)",
      "ugu",
    ]);
    expect(needsChips({ conditions: [], sensitivities: [], customAvoid: [] })).toEqual([]);
    expect(needsChips({ conditions: [], sensitivities: [UNREADABLE_NEED], customAvoid: [] })).toEqual(["A saved need NutriLens can't read"]);
  });
});

describe("9: History opens on the first tab with something in it", () => {
  it("picks scans, then viewed, then saved; all empty is Scans", () => {
    expect(defaultHistoryTab({ scans: false, viewed: true, saved: true })).toBe("viewed");
    expect(defaultHistoryTab({ scans: true, viewed: true, saved: true })).toBe("scans");
    expect(defaultHistoryTab({ scans: false, viewed: false, saved: true })).toBe("saved");
    expect(defaultHistoryTab({ scans: false, viewed: false, saved: false })).toBe("scans");
    expect(historyTabParam("viewed")).toBe("viewed");
    expect(historyTabParam("nope")).toBeNull();
    expect(historyTabParam(["saved"])).toBeNull();
  });
});

describe("10: Insights shows totals first, averages only after 3 days, and never rounds to 0", () => {
  const e = (msAgo: number, saltG: number | null, sugarsG: number | null = 1, energyKcal: number | null = 100) => ({
    eatenAt: new Date(NOW.getTime() - msAgo),
    saltG,
    sugarsG,
    energyKcal,
  });

  it("a non-zero amount is never shown as 0", () => {
    expect(formatNutrient(0.04, "g", false)).toBe("less than 0.1 g");
    expect(formatNutrient(0.4, "kcal", false)).toBe("less than 1 kcal");
    expect(formatNutrient(0.04, "g", true)).toMatch(/^at least a trace/);
    expect(formatNutrient(0, "g", false)).toBe("0 g");
    expect(formatNutrient(0.05, "g", false)).toBe("0.1 g");
    expect(formatNutrient(2.14, "g", true)).toBe("at least 2.1 g");
  });

  it("one day's entry: a total, no average, and 0.04 g isn't '0 g'", () => {
    const week = summariseIntake([e(60_000, 0.04)], 7, NOW);
    expect(week).toMatchObject({ count: 1, daysLogged: 1, averages: false });
    expect(week.salt).toEqual({ total: 0.04, perDay: null, lowerBound: false });
    expect(formatNutrient(week.salt.total, "g", week.salt.lowerBound)).toBe("less than 0.1 g");
  });

  it("averages over the days logged once there are three of them", () => {
    const two = summariseIntake([e(60_000, 1), e(DAY + 60_000, 2), e(DAY + 120_000, 3)], 7, NOW);
    expect(two).toMatchObject({ count: 3, daysLogged: 2, averages: false });
    expect(two.salt.perDay).toBeNull();
    const three = summariseIntake([e(60_000, 1), e(DAY, 2), e(2 * DAY, 3), e(40 * DAY, 100)], 30, NOW);
    expect(three).toMatchObject({ count: 3, daysLogged: 3, averages: true });
    expect(three.salt.total).toBeCloseTo(6);
    expect(three.salt.perDay).toBeCloseTo(2);
  });

  it("days are Nigerian calendar days (UTC+1)", () => {
    // 23:30 and 00:30 UTC on the same UTC date are two different days in Lagos.
    const now = new Date("2026-11-28T00:40:00Z");
    const s = summariseIntake([{ eatenAt: new Date("2026-11-27T22:30:00Z"), saltG: 1, sugarsG: 1, energyKcal: 1 }, { eatenAt: new Date("2026-11-27T23:30:00Z"), saltG: 1, sugarsG: 1, energyKcal: 1 }], 7, now);
    expect(s.daysLogged).toBe(2);
  });

  it("missing values make a lower bound; none known is null", () => {
    const s = summariseIntake([e(60_000, null), e(120_000, 1)], 7, NOW);
    expect(s.salt).toMatchObject({ total: 1, lowerBound: true });
    expect(summariseIntake([e(60_000, null)], 7, NOW).salt).toEqual({ total: null, perDay: null, lowerBound: true });
  });
});

// ---------------------------------------------------------------- against the database

describe("with the database", () => {
  let h: DbHandle;
  let dal: typeof import("./dal");
  let settings: typeof import("./account-settings");
  const session = (userId: string, sessionId = userId): Session => ({ sessionId, userId, role: "user", onboarded: true, mfaFresh: true });

  beforeAll(async () => {
    h = await connect();
    await migrate(h.db);
    (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
    dal = await import("./dal");
    settings = await import("./account-settings");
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

  async function newSession(userId: string) {
    const [row] = await h.db.insert(schema.sessions).values({ userId, expiresAt: new Date(Date.now() + DAY) }).returning();
    return row!.id;
  }

  it("2: saveMyNeeds refuses two diabetes options", async () => {
    const u = await user();
    const s = session(u.id);
    await dal.grantConsent(s);
    expect(await dal.saveMyNeeds(s, { conditions: ["diabetes", "diabetes_t1"], sensitivities: [] })).toBe("conflict");
    expect(await dal.saveMyNeeds(s, { conditions: ["diabetes_t1"], sensitivities: [] })).toBe("saved");
    expect((await dal.getMyNeeds(s)).conditions).toEqual(["diabetes_t1"]);
  });

  describe("6: change password", () => {
    it("needs the current password, refuses a weak one, and signs out the other sessions only", async () => {
      const u = await user({ passwordHash: await hashPassword("the old long password") });
      const here = await newSession(u.id);
      const other = await newSession(u.id);
      const s = session(u.id, here);

      expect(await settings.changePassword(s, { current: "wrong password here", next: "a brand new password" })).toEqual({ ok: false, code: "bad_current_password" });
      expect(await settings.changePassword(s, { current: "the old long password", next: "short" })).toEqual({ ok: false, code: "weak_password" });
      expect(await settings.changePassword(s, { current: "the old long password", next: "a brand new password" })).toEqual({ ok: true });

      const [row] = await h.db.select().from(schema.users).where(eq(schema.users.id, u.id));
      expect(await verifyPassword("a brand new password", row!.passwordHash!)).toBe(true);
      const sessions = await h.db.select().from(schema.sessions).where(eq(schema.sessions.userId, u.id));
      expect(sessions.find((x) => x.id === here)?.revokedAt).toBeNull();
      expect(sessions.find((x) => x.id === other)?.revokedAt).toBeInstanceOf(Date);
    });

    it("phone-only accounts have no password to change", async () => {
      const u = await user({ email: null, phone: "+2348030000001" });
      expect(await settings.changePassword(session(u.id), { current: "x", next: "a brand new password" })).toEqual({ ok: false, code: "no_password" });
      expect((await settings.accountSecurity(session(u.id))).hasPassword).toBe(false);
    });

    it("is rate limited per account", async () => {
      const u = await user({ passwordHash: await hashPassword("the old long password") });
      const s = session(u.id);
      for (let i = 0; i < 5; i++) await settings.changePassword(s, { current: "wrong password here", next: "a brand new password" });
      expect(await settings.changePassword(s, { current: "the old long password", next: "a brand new password" })).toEqual({ ok: false, code: "rate_limited" });
    });
  });

  describe("6: add a phone number, proved by a texted code", () => {
    const lastCode = async (to: string) => {
      const [m] = await h.db.select().from(schema.outbox).where(eq(schema.outbox.to, to)).orderBy(desc(schema.outbox.id)).limit(1);
      return /code to add this number to your account is (\d{6})/.exec(m?.body ?? "")?.[1];
    };

    it("texts a code, and the right code adds the number", async () => {
      const u = await user();
      const s = session(u.id);
      expect(await settings.requestPhoneAdd(s, "123")).toEqual({ ok: false, code: "bad_phone" });
      expect(await settings.requestPhoneAdd(s, "0803 555 0101")).toEqual({ ok: true });
      const code = (await lastCode("+2348035550101"))!;
      expect(code).toMatch(/^\d{6}$/);
      // The token is filed under the account, not the number, so it can never sign anyone in.
      const tokens = await h.db.select().from(schema.authTokens).where(eq(schema.authTokens.userId, u.id));
      expect(tokens.every((t) => t.identifier === `add-phone:${u.id}` && t.payload === "+2348035550101")).toBe(true);

      const wrong = code === "000000" ? "111111" : "000000";
      expect(await settings.verifyPhoneAdd(s, wrong)).toEqual({ ok: false, code: "bad_code" });
      expect(await settings.verifyPhoneAdd(s, code)).toEqual({ ok: true });
      const [row] = await h.db.select().from(schema.users).where(eq(schema.users.id, u.id));
      expect(row!.phone).toBe("+2348035550101");
      expect(row!.phoneVerifiedAt).toBeInstanceOf(Date);
      // Single use, and an account with a number can't start another.
      expect(await settings.verifyPhoneAdd(s, code)).toEqual({ ok: false, code: "bad_code" });
      expect(await settings.requestPhoneAdd(s, "0803 555 0102")).toEqual({ ok: false, code: "phone_exists" });
    });

    it("five wrong codes lock the code", async () => {
      const u = await user();
      const s = session(u.id);
      await settings.requestPhoneAdd(s, "0803 555 0103");
      const code = (await lastCode("+2348035550103"))!;
      const wrong = code === "000000" ? "111111" : "000000";
      for (let i = 0; i < 5; i++) await settings.verifyPhoneAdd(s, wrong);
      expect(await settings.verifyPhoneAdd(s, code)).toEqual({ ok: false, code: "bad_code" });
    });

    it("a number another account uses is refused after the code proves ownership", async () => {
      await user({ email: null, phone: "+2348035550104" });
      const u = await user();
      const s = session(u.id);
      expect(await settings.requestPhoneAdd(s, "08035550104")).toEqual({ ok: true });
      expect(await settings.verifyPhoneAdd(s, (await lastCode("+2348035550104"))!)).toEqual({ ok: false, code: "phone_taken" });
      const [row] = await h.db.select().from(schema.users).where(eq(schema.users.id, u.id));
      expect(row!.phone).toBeNull();
    });

    it("someone else's code doesn't work on your account", async () => {
      const a = await user();
      const b = await user();
      await settings.requestPhoneAdd(session(a.id), "0803 555 0105");
      const code = (await lastCode("+2348035550105"))!;
      expect(await settings.verifyPhoneAdd(session(b.id), code)).toEqual({ ok: false, code: "bad_code" });
    });
  });
});
