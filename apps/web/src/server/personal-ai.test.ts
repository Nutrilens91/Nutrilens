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

  it("a product with no day verdict gets a pack guide, never day tips (owner's decision 2026-12-26)", async () => {
    const s = await person("stop@example.com", { ai: true });
    await dal.saveMyNeeds(s, { conditions: [], sensitivities: ["gluten"], customAvoid: [] });
    const needs = await dal.getMyNeeds(s);
    const snap = (await dal.liveResult(s, "noodles"))!;
    expect(snap.assessment.status).toBe("not_suitable");
    const r = await ra.resultAdvice(s, { snap, ctx: pc.dayContext(snap.product, needs, []), needs, who: null, recent: [] });
    if (r.state !== "on") throw new Error("expected a pack guide");
    expect(r.mode).toBe("pack");
    expect(r.ask).toBe(true);
    // The rules' verdict travels with it, and the person's limits even with no day to compare.
    expect(r.input.rating.label).toBe("Not suitable");
    expect(r.input.portion).toBeNull();
    expect(r.input.limits.length).toBeGreaterThan(0);
    const a = (await r.advice)!;
    expect(a.kind).toBe("pack");
    expect(a.concerns).toEqual([]);
    const text = JSON.stringify(a);
    // Kept: what to avoid and what to read. Dropped: the invented figure, the pass, and the item that offers what they avoid.
    expect(a.avoid).toHaveLength(1);
    expect(a.avoid[0]!.title).toMatch(/^Avoid /);
    expect(a.tips.map((t) => t.title)).toContain("Read the 'may contain' line.");
    expect(text).not.toContain("987");
    expect(text).not.toContain("safe");
    expect(text).not.toMatch(/Try .* oil/);
  });

  it("without the tick the pack guide is offered; with nothing on the profile there is none", async () => {
    const { s, snap, needs } = await setup("packoffer@example.com", false);
    expect(await ra.resultAdvice(s, { snap, ctx: null, needs, who: null, recent: [] })).toEqual({ state: "offer", ask: false });
    const t = await person("nothing@example.com", { ai: true });
    const none = { conditions: [], sensitivities: [], customAvoid: [] };
    expect(ra.hasRestrictions(none)).toBe(false);
    expect(ra.hasRestrictions({ ...none, customAvoid: ["okra"] })).toBe(true);
    expect(await ra.resultAdvice(t, { snap, ctx: null, needs: none, who: null, recent: [] })).toEqual({ state: "off", ask: true });
    // Without the tick it is offered to them too: the result's "Ask AI" button then says how to turn it on.
    const u = await person("nothing-off@example.com", { ai: false });
    expect(await ra.resultAdvice(u, { snap, ctx: null, needs: none, who: null, recent: [] })).toEqual({ state: "offer", ask: false });
  });
});

describe("the review before advice is shown", () => {
  const base = {
    kind: "day" as const,
    avoid: [],
    concerns: [{ about: "sugar", text: "An unsound concern.", level: "caution" as const }],
    tips: [
      { title: "Have half the pack.", text: "It halves the sugar you take in." },
      { title: "Use a smaller cup.", text: "An unsound claim about dilution." },
    ],
    options: { a: "A sound reason.", b: "An unsound reason." },
    ingredients: [{ name: "E621", text: "A flavour enhancer." }, { name: "Molasses", text: "An unsound health claim." }],
    model: "m",
  };

  it("takes out what the reviewer turns down, and nothing else", async () => {
    const items = advice.reviewItems(base);
    expect(items.map((x) => x.part)).toEqual(["tip", "tip", "concern", "option", "option", "ingredient", "ingredient"]);
    // The fixture reviewer turns down an item that says it is unsound.
    const out = (await advice.reviewAdvice({} as never, base))!;
    expect(out.tips.map((t) => t.title)).toEqual(["Have half the pack."]);
    expect(out.concerns).toEqual([]);
    expect(out.options).toEqual({ a: "A sound reason." });
    expect(out.ingredients.map((i) => i.name)).toEqual(["E621"]);
    // It can only take away: the text that stays is untouched.
    expect(out.tips[0]).toEqual(base.tips[0]);
  });

  it("no advice when nothing sound is left; all of it when the reviewer has no complaint or says nothing", () => {
    expect(advice.applyReview(base, [{ n: 1, ok: false }, { n: 2, ok: false }, { n: 3, ok: false }])).toBeNull();
    expect(advice.applyReview(base, [])).toBe(base);
    expect(advice.applyReview(base, [{ n: 1, ok: true }, { n: 99, ok: false }])).toEqual(base);
  });

  it("can be switched off", async () => {
    process.env.ADVICE_REVIEW = "0";
    expect(advice.reviewOn()).toBe(false);
    expect(await advice.reviewAdvice({} as never, base)).toBe(base);
    delete process.env.ADVICE_REVIEW;
    expect(advice.reviewOn()).toBe(true);
  });
});

describe("what the pack says", () => {
  const PACK = "Ingredients: wheat flour, palm oil, roasted peanuts (8%), salt. May contain milk. Salt 1.2 g per 100 g.";

  it("reads a pack box and an unlisted product from a body, and nothing odd", () => {
    expect(ask.parsePack("  Wheat flour,\n salt  ")).toBe("Wheat flour, salt");
    expect(ask.parsePack("x")).toBeNull();
    expect(ask.parsePack("x".repeat(ask.MAX_PACK + 1))).toBeNull();
    expect(ask.parsePack(7)).toBeNull();
    expect(ra.parseAskTarget({ unlisted: "1", what: " instant   noodles " })).toEqual({ unlisted: { what: "instant noodles" }, personId: null });
    expect(ra.parseAskTarget({ unlisted: true })).toEqual({ unlisted: { what: null }, personId: null });
    expect(ra.parseAskTarget({ unlisted: "yes" })).toBeNull();
    expect(ra.parseWhat("<script>")).toBe("script");
  });

  it("the rules check the typed words before the model answers, and their finding comes back with the answer", async () => {
    const s = await person("pack@example.com", { ai: true });
    const tobi = (await dal.addPerson(s, "Tobi", { age: 6 })) as { id: string };
    await dal.saveMyNeeds(s, { conditions: [], sensitivities: ["gluten"], customAvoid: [] }, tobi.id);
    // A product NutriLens has no record of: the peanut on the pack is found by the rules, for a peanut allergy.
    const ctx = (await ra.askContext(s, { unlisted: { what: "groundnut biscuits" } }, { pack: PACK }))!;
    expect(ctx.unlisted).toBe(true);
    expect(ctx.rated).toBe(false);
    expect(ctx.productName).toBe("groundnut biscuits");
    expect(ctx.input.pack!.says).toBe(PACK);
    expect(ctx.input.pack!.matched.join(" ")).toMatch(/peanut/i);
    // The same words, checked for the child's own avoids, and said about the child by name.
    expect(ctx.input.others[0]!.packMatched!.join(" ")).toMatch(/wheat|gluten/i);
    expect(ctx.input.others[0]!.packMatched![0]).toMatch(/^Tobi's health profile says they have .* isn't suitable for Tobi\.$/);
    const forTobi = (await ra.askContext(s, { unlisted: { what: "bread" }, personId: tobi.id }, { pack: "Ingredients: wheat flour, yeast, salt." }))!;
    expect(forTobi.input.pack!.matched[0]).toMatch(/^Tobi's health profile says they have/);
    expect(forTobi.input.pack!.matched.join(" ")).not.toMatch(/\byou\b/i);
    const a = await ask.askAbout(ctx.input, ask.packQuestion(null));
    if (a.kind !== "answer") throw new Error("expected an answer");
    expect(a.pack!.found.join(" ")).toMatch(/peanut/i);
    expect(a.pack!.checkedFor.length).toBeGreaterThan(0);
    expect(a.basedOn).toContain("what you read off the pack");
    expect(a.text).toMatch(/^Don't have it/);
  });

  it("nothing found is said about the typed words only, and never as a pass", async () => {
    const s = await person("packclear@example.com", { ai: true });
    const ctx = (await ra.askContext(s, { unlisted: { what: null } }, { pack: "Ingredients: rice, water, salt." }))!;
    expect(ctx.input.pack!.matched).toEqual([]);
    const a = await ask.askAbout(ctx.input, ask.packQuestion(null));
    expect(a).toMatchObject({ kind: "answer", pack: { found: [] } });
    // A model that calls it safe from a shopper's reading is not shown.
    expect(await ask.askAbout(ctx.input, "pass it")).toEqual({ kind: "answer", text: ask.PACK_ONLY_ANSWER, basedOn: ["what you read off the pack"], pack: { found: [], checkedFor: ctx.input.person.avoids } });
  });

  it("an allergen the rules found is shown even when the model has no usable answer", async () => {
    const s = await person("packdown@example.com", { ai: true });
    const ctx = (await ra.askContext(s, { unlisted: { what: null } }, { pack: PACK }))!;
    // The fixture's "invent" answer fails the number check: the same path as a model that can't be reached.
    const a = await ask.askAbout(ctx.input, "invent something");
    if (a.kind !== "answer") throw new Error("the rules' finding was lost");
    expect(a.pack!.found.join(" ")).toMatch(/peanut/i);
    expect(a.text).toBe(ask.PACK_FOUND_ANSWER);
    // Without a pack reading there is nothing to fall back on.
    const plain = (await ra.askContext(s, { unlisted: { what: null } }))!;
    expect(await ask.askAbout(plain.input, "invent something")).toEqual({ kind: "unavailable", text: ask.UNAVAILABLE_ANSWER });
  });

  it("a catalogue product is checked with the record and the typed words together", async () => {
    const s = await person("packscan@example.com", { ai: true });
    const scan = (await dal.createScan(s, "noodles", "search")) as { scanId: string };
    const plain = (await ra.askContext(s, { scanId: scan.scanId }))!;
    expect(plain.input.pack).toBeUndefined();
    const withPack = (await ra.askContext(s, { scanId: scan.scanId }, { pack: "May contain peanuts." }))!;
    expect(withPack.input.pack!.matched.join(" ")).toMatch(/peanut/i);
    // The record itself is as it was: the reading is the shopper's, kept apart from it.
    expect(withPack.input.product).toEqual(plain.input.product);
  });

  it("with no record and nothing typed, the answer starts from 'Not in NutriLens' and a guide to the pack", async () => {
    const s = await person("unlisted@example.com", { ai: true });
    const ctx = (await ra.askContext(s, { unlisted: { what: "malt drink" } }))!;
    expect(ctx.input.rating).toMatchObject({ label: "Not in NutriLens", score: null });
    expect(ctx.input.product).toMatchObject({ name: "malt drink", ingredients: [] });
    expect(ctx.back).toBe("/scan");
    const guide = await ra.unlistedGuide(ctx);
    expect(guide).toMatchObject({ kind: "pack" });
    expect(guide!.avoid.length + guide!.tips.length).toBeGreaterThan(0);
    expect(ask.suggestedQuestions({ kind: "food", who: null, others: [], pack: true })[0]).toBe("What should I look for on the pack?");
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
