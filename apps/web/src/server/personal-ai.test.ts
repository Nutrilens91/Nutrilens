import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { connect, migrate, schema, type DbHandle } from "@nutrilens/db";
import type { Session } from "./session";

/**
 * Personal nutrition AI plan (2026-12-23), phases 2, 3 and 5: the day context a result starts
 * from, the advice written for a person, and follow-up questions. The adviser runs on fixtures
 * (no network): each fixture answer includes things the checks must drop.
 */

process.env.JOBS_INLINE = "0";
process.env.RESULT_EXPLAINER = "fixture";

let h: DbHandle;
let dal: typeof import("./dal");
let advice: typeof import("./ai-advice");
let ask: typeof import("./ask");
let ra: typeof import("./result-advice");
let pc: typeof import("./personal-context");
let ft: typeof import("./food-tracking");

const session = (userId: string): Session => ({ sessionId: userId, userId, role: "user", onboarded: true, mfaFresh: true });
const ME = { conditions: ["hypertension"], sensitivities: ["peanut"], customAvoid: [] };
const ABOUT = { age: 42, sex: "female", heightCm: 168, weightKg: 81, goal: "lose", activity: "moderate" };

async function person(email: string, opts: { ai?: boolean } = {}) {
  const [u] = await h.db.insert(schema.users).values({ email, onboardedAt: new Date(), ageConfirmedAt: new Date() }).returning();
  const s = session(u!.id);
  await dal.grantConsent(s);
  expect(await dal.saveMyNeeds(s, ME)).toBe("saved");
  expect(await dal.saveMyAbout(s, ABOUT)).toBe("saved");
  if (opts.ai) await dal.grantConsent(s, "ai_advice");
  return s;
}

beforeAll(async () => {
  h = await connect();
  await migrate(h.db);
  (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
  dal = await import("./dal");
  advice = await import("./ai-advice");
  ask = await import("./ask");
  ra = await import("./result-advice");
  pc = await import("./personal-context");
  ft = await import("./food-tracking");
  await (await import("./catalogue")).seedDemoCatalogue(h.db);
}, 120_000);

afterAll(async () => {
  await h?.close();
});

describe("the day a result starts from", () => {
  it("counts what the person logged today against their own limits", async () => {
    const s = await person("day@example.com");
    const scan = (await dal.createScan(s, "noodles", "search")) as { scanId: string };
    const snap = (await dal.getMyScan(s, scan.scanId))!.snapshot!;
    const needs = await dal.getMyNeeds(s);
    const before = pc.dayContext(snap.product, needs, await ft.logsFromLastHours(s, 36))!;
    expect(before.eaten).toEqual({});
    expect(before.targets.list.find((t) => t.nutrient === "salt_g")!.amount).toBe(3.75);
    expect(before.targets.list.find((t) => t.nutrient === "energy_kcal")!.amount).toBe(1800);
    expect(before.choices.choices.map((c) => c.amount)).toEqual([35, 70, 140]);

    await dal.createLog(s, { clientId: randomUUID(), scanId: scan.scanId, amount: { packs: 1 } });
    const after = pc.dayContext(snap.product, needs, await ft.logsFromLastHours(s, 36))!;
    // 70 g at 2.8 g of salt per 100 g.
    expect(after.eaten.salt_g).toBeCloseTo(2, 1);
    expect(after.who).toBeNull();
  });

  it("has nothing to compare for a baby or toddler", async () => {
    const s = await person("baby@example.com");
    const snap = (await dal.liveResult(s, "noodles"))!;
    expect(pc.dayContext(snap.product, { conditions: ["infant"], sensitivities: [] }, [])).toBeNull();
  });
});

describe("advice written for a person", () => {
  async function setup(email: string, ai = true) {
    const s = await person(email, { ai });
    const snap = (await dal.liveResult(s, "noodles"))!;
    const needs = await dal.getMyNeeds(s);
    const ctx = pc.dayContext(snap.product, needs, []);
    return { s, snap, needs, ctx };
  }

  it("is offered, not given, until the person ticks the box", async () => {
    const { s, snap, needs, ctx } = await setup("offer@example.com", false);
    const r = await ra.resultAdvice(s, { snap, ctx, needs, who: null, recent: [] });
    expect(r).toEqual({ state: "offer", ask: false });
  });

  it("sends the profile and the day, and never who the person is", async () => {
    const { s, snap, needs, ctx } = await setup("sent@example.com");
    const r = await ra.resultAdvice(s, { snap, ctx, needs, who: null, recent: [] });
    if (r.state !== "on") throw new Error("expected advice");
    expect(r.input.person).toMatchObject({ name: null, age: 42, goal: "lose weight", conditions: ["high blood pressure"], avoids: ["peanut"] });
    expect(r.input.portion?.verdict).toBe("tight");
    expect(r.input.limits.find((l) => l.nutrient === "salt")).toMatchObject({ perDay: "3.75 g", personal: true });
    const sent = JSON.stringify(r.input);
    expect(sent).not.toContain(s.userId);
    expect(sent).not.toMatch(/sent@example\.com|sessionId|email/);
  });

  it("drops an invented number, a tip that names something they avoid and an option the rules never offered", async () => {
    const { s, snap, needs, ctx } = await setup("checks@example.com");
    const r = await ra.resultAdvice(s, { snap, ctx, needs, who: null, recent: [] });
    if (r.state !== "on") throw new Error("expected advice");
    const a = (await r.advice)!;
    expect(a.tips.map((t) => t.title)).toEqual(["Have a smaller amount.", "Go easy on salty food later today."]);
    expect(JSON.stringify(a)).not.toMatch(/987|peanut|not-offered/);
    expect(Object.keys(a.options).every((id) => r.input.options.some((o) => o.id === id))).toBe(true);
    expect(a.ingredients).toEqual([{ name: "Wheat flour", text: "A listed ingredient." }]);
  });

  it("lets the AI add a concern about something on the label, and only that (owner's decision 2026-12-24)", async () => {
    const { s, snap, needs, ctx } = await setup("concerns@example.com");
    const r = await ra.resultAdvice(s, { snap, ctx, needs, who: null, recent: [] });
    if (r.state !== "on") throw new Error("expected advice");
    // The fixture raises one concern about the last listed ingredient, one about "unicorn dust", and
    // one about a listed ingredient that clashes with nothing this person declared.
    const a = (await r.advice)!;
    expect(a.concerns).toHaveLength(1);
    expect(r.input.product.ingredients.map((i) => i.toLowerCase())).toContain(a.concerns[0]!.about.toLowerCase());
    expect(JSON.stringify(a.concerns)).not.toMatch(/unicorn|isn't about this person/);
    const base = { tips: [], options: [], ingredients: [] };
    const on = r.input.product.ingredients[0]!;
    const mine = r.input.person.conditions[0]!;
    // The real model warned someone with a peanut allergy about apple, banana and gluten (2026-12-24).
    expect(advice.groundedAdvice(r.input, { ...base, concerns: [{ about: on, clashesWith: "gluten", text: "Not one of their needs.", level: "avoid" }] }, "m")).toBeNull();
    // Not on the label, an invented number, or something the rules already said: dropped.
    expect(advice.groundedAdvice(r.input, { ...base, concerns: [{ about: "caffeine anhydrous", clashesWith: mine, text: "Not on this label.", level: "avoid" }] }, "m")).toBeNull();
    expect(advice.groundedAdvice(r.input, { ...base, concerns: [{ about: on, clashesWith: mine, text: "It has 987 mg of something.", level: "caution" }] }, "m")).toBeNull();
    const said = { ...r.input, rating: { ...r.input.rating, reasons: [{ kind: "note", text: `Contains ${on}.` }] } };
    expect(advice.groundedAdvice(said, { ...base, concerns: [{ about: on, clashesWith: mine, text: "Already raised by the rules.", level: "caution" }] }, "m")).toBeNull();
    // A concern alone is still worth showing, with no tips.
    const alone = advice.groundedAdvice(r.input, { ...base, concerns: [{ about: on, clashesWith: mine, text: "Made from something you avoid.", level: "avoid" }] }, "m")!;
    expect(alone.concerns).toEqual([{ about: on, text: "Made from something you avoid.", level: "avoid" }]);
    expect(alone.tips).toEqual([]);
  });

  it("gives nothing rather than advice where every tip fails", async () => {
    const { s, snap, needs, ctx } = await setup("none@example.com");
    const r = await ra.resultAdvice(s, { snap, ctx, needs, who: null, recent: [] });
    if (r.state !== "on") throw new Error("expected advice");
    expect(advice.groundedAdvice(r.input, { tips: [{ title: "Eat 55 packs.", text: "Why not." }], options: [], ingredients: [] }, "m")).toBeNull();
    // A number that is in the data passes: the personal salt limit.
    expect(advice.groundedAdvice(r.input, { tips: [{ title: "Stay under 3.75 g of salt.", text: "It is your limit." }], options: [], ingredients: [] }, "m")?.tips).toHaveLength(1);
  });

  it("isn't written for a product that is Not suitable: the rules' words are the answer", async () => {
    const s = await person("stop@example.com", { ai: true });
    await dal.saveMyNeeds(s, { conditions: [], sensitivities: ["gluten"], customAvoid: [] });
    const needs = await dal.getMyNeeds(s);
    const snap = (await dal.liveResult(s, "noodles"))!;
    expect(snap.assessment.status).toBe("not_suitable");
    const r = await ra.resultAdvice(s, { snap, ctx: pc.dayContext(snap.product, needs, []), needs, who: null, recent: [] });
    // No tips, but a question can still be asked.
    expect(r).toEqual({ state: "off", ask: true });
  });
});

describe("ask about this product", () => {
  async function context(email: string) {
    const s = await person(email, { ai: true });
    const tobi = (await dal.addPerson(s, "Tobi", { age: 6 })) as { id: string };
    await dal.saveMyNeeds(s, { conditions: [], sensitivities: ["gluten"], customAvoid: [] }, tobi.id);
    const scan = (await dal.createScan(s, "noodles", "search")) as { scanId: string };
    return { s, tobi: tobi.id, scanId: scan.scanId };
  }

  it("reads the target from a URL or body, and nothing that isn't an id", () => {
    const id = randomUUID();
    expect(ra.parseAskTarget({ scan: id, for: id })).toEqual({ scanId: id, personId: id });
    expect(ra.parseAskTarget({ product: "noodles" })).toEqual({ productId: "noodles", personId: null });
    expect(ra.parseAskTarget({ scan: "../etc" })).toBeNull();
    expect(ra.parseAskTarget({ product: "a b" })).toBeNull();
    expect(ask.parseQuestion("  Can I eat\nthis   every day? ")).toBe("Can I eat this every day?");
    expect(ask.parseQuestion("hi")).toBeNull();
    expect(ask.parseQuestion("x".repeat(301))).toBeNull();
    expect(ask.parseTurns([{ question: "Is it salty?", answer: "Yes." }, { question: 1, answer: "x" }, "junk"])).toEqual([{ question: "Is it salty?", answer: "Yes." }]);
  });

  it("answers from the result, and says what the answer stands on", async () => {
    const { s, scanId } = await context("ask@example.com");
    const ctx = (await ra.askContext(s, { scanId }))!;
    expect(ctx.back).toBe(`/scans/${scanId}`);
    const a = await ask.askAbout(ctx.input, "Can I eat this every day?");
    expect(a).toMatchObject({ kind: "answer", basedOn: ["your daily limits", "what is logged for you today"] });
    // "week" was named by the model but nothing was logged: a source that wasn't sent is never listed.
    expect(JSON.stringify(a)).not.toContain("last 7 days");
  });

  it("answers about someone else on the account from the rules' own result for them", async () => {
    const { s, scanId } = await context("others@example.com");
    const ctx = (await ra.askContext(s, { scanId }))!;
    expect(ctx.input.others).toHaveLength(1);
    expect(ctx.input.others[0]).toMatchObject({ name: "Tobi", age: 6, avoids: ["gluten"], rating: { label: "Not suitable" } });
    const a = await ask.askAbout(ctx.input, "Is it OK for Tobi?");
    expect(a).toMatchObject({ kind: "answer", text: "For Tobi, NutriLens rates it: Not suitable.", basedOn: ["the profile of Tobi"] });
  });

  it("a result opened for one of their people is that person's", async () => {
    const { s, scanId, tobi } = await context("for@example.com");
    const ctx = (await ra.askContext(s, { scanId, personId: tobi }))!;
    expect(ctx.who).toBe("Tobi");
    expect(ctx.back).toBe(`/scans/${scanId}?for=${tobi}`);
    expect(ctx.input.person).toMatchObject({ name: "Tobi", age: 6 });
    expect(ctx.input.rating.label).toBe("Not suitable");
    expect(ctx.input.others).toEqual([]);
  });

  it("gives the fixed answer for medicines without asking the model, and for what the model calls medical", async () => {
    const { s, scanId } = await context("medical@example.com");
    const ctx = (await ra.askContext(s, { scanId }))!;
    for (const q of ["If I cut salt, can I stop my blood pressure tablets?", "Symptoms of high blood pressure?"]) {
      const a = await ask.askAbout(ctx.input, q);
      expect(a).toEqual({ kind: "medical", ...ask.MEDICAL_ANSWER });
    }
    expect(ask.isMedicineQuestion("Is this a nice treat?")).toBe(false);
    expect(ask.isMedicineQuestion("Does it affect my insulin dose?")).toBe(true);
  });

  it("never shows the model's words for an off-topic question or an invented number", async () => {
    const { s, scanId } = await context("guard@example.com");
    const ctx = (await ra.askContext(s, { scanId }))!;
    expect(await ask.askAbout(ctx.input, "Football scores?")).toEqual({ kind: "off_topic", text: ask.OFF_TOPIC_ANSWER });
    expect(await ask.askAbout(ctx.input, "Invent something")).toEqual({ kind: "unavailable", text: ask.UNAVAILABLE_ANSWER });
  });

  it("someone else's scan reads the same as none", async () => {
    const { scanId } = await context("owner@example.com");
    const other = await person("stranger@example.com", { ai: true });
    expect(await ra.askContext(other, { scanId })).toBeNull();
    expect(await ra.askContext(other, { scanId: randomUUID() })).toBeNull();
  });

  it("suggests questions that fit the product and the account", () => {
    expect(ask.suggestedQuestions({ kind: "food", who: null, others: ["Tobi"] })).toEqual(["Can I eat this every day?", "Is it OK for Tobi?", "What can I have it with?"]);
    expect(ask.suggestedQuestions({ kind: "drink", who: "Tobi", others: [] })).toEqual(["Can Tobi have this every day?", "What would be a better drink?"]);
  });
});
