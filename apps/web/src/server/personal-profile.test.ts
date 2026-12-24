import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dailyTargets, type HealthNeeds } from "@nutrilens/rules";
import { connect, migrate, schema, type DbHandle } from "@nutrilens/db";
import { profileHash } from "./result-cache";
import type { Session } from "./session";
import { parseAbout, parseNeeds, parsePersonName, readStoredNeeds } from "./validate";

/**
 * Personal nutrition AI plan (2026-12-23), phases 0, 1 and 6: "About you" in the health profile,
 * the people an account shops for, the separate consent to advice written by AI, and a food log
 * per person.
 */

process.env.JOBS_INLINE = "0";

describe("About you: validation", () => {
  it("keeps what is given and leaves empty fields out", () => {
    expect(parseAbout({ age: "42", sex: "female", heightCm: 168, weightKg: "81.5", goal: "lose", activity: "moderate" })).toEqual({
      age: 42,
      sex: "female",
      heightCm: 168,
      weightKg: 81.5,
      goal: "lose",
      activity: "moderate",
    });
    expect(parseAbout({ age: "", sex: "", heightCm: null })).toEqual({});
    expect(parseAbout(undefined)).toEqual({});
  });
  it("refuses values it can't use instead of guessing", () => {
    expect(parseAbout({ age: 0 })).toBeNull();
    expect(parseAbout({ age: 41.5 })).toBeNull();
    expect(parseAbout({ age: 300 })).toBeNull();
    expect(parseAbout({ weightKg: "heavy" })).toBeNull();
    expect(parseAbout({ sex: "other" })).toBeNull();
    expect(parseAbout({ goal: "bulk" })).toBeNull();
    expect(parseAbout("42")).toBeNull();
  });
  it("is part of the needs only when given, and survives a lenient read", () => {
    const plain = parseNeeds({ conditions: ["diabetes"], sensitivities: [] })!;
    expect(plain).not.toHaveProperty("about");
    expect(parseNeeds({ conditions: [], sensitivities: [], about: { age: 30 } })!.about).toEqual({ age: 30 });
    expect(parseNeeds({ conditions: [], sensitivities: [], about: { age: -1 } })).toBeNull();
    // A profile with an id this code doesn't know keeps its readable "about".
    expect(readStoredNeeds({ conditions: ["future_condition"], sensitivities: [], about: { age: 30 } }).about).toEqual({ age: 30 });
  });
  it("accepts a first name for a person, and nothing that isn't one", () => {
    expect(parsePersonName("  Tobi ")).toBe("Tobi");
    expect(parsePersonName("Mary-Anne O'Neil")).toBe("Mary-Anne O'Neil");
    expect(parsePersonName("")).toBeNull();
    expect(parsePersonName("<b>x</b>")).toBeNull();
    expect(parsePersonName("x".repeat(31))).toBeNull();
  });
  it("changes the profile hash, so a stored result is known to be out of date", () => {
    const base: HealthNeeds = { conditions: ["hypertension"], sensitivities: [] };
    const a = profileHash("secret", "u1", base);
    expect(profileHash("secret", "u1", { ...base, about: {} })).toBe(a);
    expect(profileHash("secret", "u1", { ...base, about: { weightKg: 81 } })).not.toBe(a);
    expect(profileHash("secret", "u1", { ...base, about: { age: 42, weightKg: 81 } })).toBe(profileHash("secret", "u1", { ...base, about: { weightKg: 81, age: 42 } }));
  });
});

describe("profile storage", () => {
  let h: DbHandle;
  let dal: typeof import("./dal");
  const session = (userId: string): Session => ({ sessionId: userId, userId, role: "user", onboarded: true, mfaFresh: true });

  async function person(email: string, consent = true) {
    const [u] = await h.db.insert(schema.users).values({ email, onboardedAt: new Date(), ageConfirmedAt: new Date() }).returning();
    const s = session(u!.id);
    if (consent) await dal.grantConsent(s);
    return s;
  }

  beforeAll(async () => {
    h = await connect();
    await migrate(h.db);
    (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
    dal = await import("./dal");
    await (await import("./catalogue")).seedDemoCatalogue(h.db);
  }, 120_000);

  afterAll(async () => {
    await h?.close();
  });

  it("saves About you beside the health needs, and neither autosave drops the other", async () => {
    const s = await person("about@example.com");
    expect(await dal.saveMyNeeds(s, { conditions: ["hypertension"], sensitivities: ["peanut"], customAvoid: [] })).toBe("saved");
    expect(await dal.saveMyAbout(s, { age: 42, sex: "female", heightCm: 168, weightKg: 81, goal: "lose", activity: "moderate" })).toBe("saved");
    // The health-needs editor sends no "about": it must stay.
    expect(await dal.saveMyNeeds(s, { conditions: ["hypertension", "cholesterol"], sensitivities: ["peanut"], customAvoid: [] })).toBe("saved");
    const needs = await dal.getMyNeeds(s);
    expect(needs.conditions).toEqual(["hypertension", "cholesterol"]);
    expect(needs.about).toMatchObject({ age: 42, goal: "lose" });
    expect(dailyTargets(needs).list.find((t) => t.nutrient === "energy_kcal")!.amount).toBe(1800);
    // Clearing every field removes it.
    expect(await dal.saveMyAbout(s, {})).toBe("saved");
    expect(await dal.getMyNeeds(s)).not.toHaveProperty("about");
  });

  it("refuses an under-18 age for the account holder, and anything without consent", async () => {
    const s = await person("adult@example.com");
    expect(await dal.saveMyAbout(s, { age: 12 })).toBe("invalid");
    expect(await dal.saveMyAbout(s, { age: "old" })).toBe("invalid");
    const none = await person("noconsent@example.com", false);
    expect(await dal.saveMyAbout(none, { age: 40 })).toBe("no_consent");
    expect(await dal.addPerson(none, "Tobi", { age: 6 })).toBe("no_consent");
  });

  it("keeps people with their own needs, apart from the account holder's", async () => {
    const s = await person("family@example.com");
    await dal.saveMyNeeds(s, { conditions: ["hypertension"], sensitivities: ["peanut"], customAvoid: [] });
    const added = await dal.addPerson(s, "Tobi", { age: "6" });
    expect(added).toHaveProperty("id");
    const id = (added as { id: string }).id;
    expect(await dal.addPerson(s, "tobi", {})).toBe("invalid");
    expect(await dal.addPerson(s, "<script>", {})).toBe("invalid");
    expect(await dal.saveMyNeeds(s, { conditions: [], sensitivities: ["milk"], customAvoid: [] }, id)).toBe("saved");
    expect(await dal.saveMyNeeds(s, { conditions: [], sensitivities: [] }, randomUUID())).toBe("invalid");

    const tobi = await dal.needsOf(s, id);
    expect(tobi.who).toBe("Tobi");
    expect(tobi.needs.sensitivities).toEqual(["milk"]);
    expect(tobi.needs.about).toEqual({ age: 6 });
    expect(dailyTargets(tobi.needs).list.find((t) => t.nutrient === "salt_g")!.amount).toBe(3);
    // The account holder is untouched, and an unknown id falls back to them.
    const me = await dal.needsOf(s, "not-a-person");
    expect(me.who).toBeNull();
    expect(me.needs.sensitivities).toEqual(["peanut"]);
    // Saving the account holder's needs keeps the people.
    await dal.saveMyNeeds(s, { conditions: [], sensitivities: ["peanut"], customAvoid: [] });
    expect((await dal.getMyPeople(s)).map((p) => p.name)).toEqual(["Tobi"]);

    // Someone else can't read or change them.
    const other = await person("other@example.com");
    expect(await dal.getMyPeople(other)).toEqual([]);
    expect(await dal.saveMyAbout(other, { age: 7 }, id)).toBe("invalid");
    expect(await dal.removePerson(other, id)).toBe(false);

    expect(await dal.removePerson(s, id)).toBe(true);
    expect(await dal.getMyPeople(s)).toEqual([]);
  });

  it("stops at six people", async () => {
    const s = await person("six@example.com");
    for (const n of ["Ada", "Bisi", "Chidi", "Dayo", "Efe", "Femi"]) expect(await dal.addPerson(s, n, {})).toHaveProperty("id");
    expect(await dal.addPerson(s, "Gbenga", {})).toBe("full");
  });

  it("deletes people with the health data", async () => {
    const s = await person("gone@example.com");
    await dal.addPerson(s, "Tobi", { age: 6 });
    await dal.deleteMyHealthData(s);
    expect(await dal.getMyPeople(s)).toEqual([]);
  });

  it("records the consent to AI advice on its own", async () => {
    const s = await person("ai@example.com");
    expect(await dal.myAiConsent(s)).toBe(false);
    expect(await dal.grantConsent(s, "ai_advice")).toBe(true);
    expect(await dal.myAiConsent(s)).toBe(true);
    expect((await dal.getMe(s))!.aiConsent).toBe(true);
    await dal.withdrawConsent(s, "ai_advice");
    expect(await dal.myAiConsent(s)).toBe(false);
    // The health consent and the profile are untouched by it.
    expect((await dal.getMe(s))!.consent.active).toBe(true);
  });

  it("keeps each person's food log apart", async () => {
    const s = await person("logs@example.com");
    const id = ((await dal.addPerson(s, "Tobi", { age: 6 })) as { id: string }).id;
    const scan = (await dal.createScan(s, "noodles", "search")) as { scanId: string };
    expect(await dal.createLog(s, { clientId: randomUUID(), scanId: scan.scanId, amount: { packs: 1 } })).toHaveProperty("id");
    expect(await dal.createLog(s, { clientId: randomUUID(), scanId: scan.scanId, amount: { packs: 0.5 }, personId: id })).toHaveProperty("id");
    const mine = await dal.listMyLogs(s);
    const theirs = await dal.listMyLogs(s, { owner: id });
    expect(mine).toHaveLength(1);
    expect(mine[0]!.personId).toBeNull();
    expect(theirs).toHaveLength(1);
    expect(theirs[0]!.personId).toBe(id);
    expect(await dal.listMyLogs(s, { owner: "all" })).toHaveLength(2);
    expect(await dal.listLogsForScan(s, scan.scanId, id)).toHaveLength(1);
    // Removing the person removes what was logged for them, and nothing of the account holder's.
    await dal.removePerson(s, id);
    expect(await dal.listMyLogs(s, { owner: "all" })).toHaveLength(1);
  });
});
