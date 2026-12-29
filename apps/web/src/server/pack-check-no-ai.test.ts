import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, migrate, schema, type DbHandle } from "@nutrilens/db";
import type { Session } from "./session";

/**
 * The pack check with the adviser switched off (2026-12-29): what a shopper types off a pack is
 * checked by the fixed rules and answered with fixed words. No model, no AI consent.
 */

process.env.JOBS_INLINE = "0";
delete process.env.RESULT_EXPLAINER;

let h: DbHandle;
let dal: typeof import("./dal");
let ask: typeof import("./ask");
let ra: typeof import("./result-advice");

const session = (userId: string): Session => ({ sessionId: userId, userId, role: "user", onboarded: true, mfaFresh: true });

async function person(email: string, needs: { conditions: string[]; sensitivities: string[]; customAvoid: string[] }) {
  const [u] = await h.db.insert(schema.users).values({ email, onboardedAt: new Date(), ageConfirmedAt: new Date() }).returning();
  const s = session(u!.id);
  await dal.grantConsent(s);
  expect(await dal.saveMyNeeds(s, needs)).toBe("saved");
  return s;
}

beforeAll(async () => {
  h = await connect();
  await migrate(h.db);
  (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
  dal = await import("./dal");
  ask = await import("./ask");
  ra = await import("./result-advice");
}, 120_000);

afterAll(async () => {
  await h?.close();
});

describe("the pack check with the adviser switched off", () => {
  it("the adviser is off, and the person never agreed to AI advice", async () => {
    expect(ask.askOn()).toBe(false);
    const s = await person("off-consent@example.com", { conditions: [], sensitivities: ["peanut"], customAvoid: [] });
    expect(await dal.myAiConsent(s)).toBe(false);
  });

  it("an allergen in what was typed is found by the rules and shown with fixed words", async () => {
    const s = await person("off-found@example.com", { conditions: ["hypertension"], sensitivities: ["peanut"], customAvoid: [] });
    const ctx = (await ra.askContext(s, { unlisted: { what: "groundnut biscuits" } }, { pack: "Ingredients: wheat flour, sugar, roasted peanuts, palm oil, salt." }))!;
    const a = await ask.askAbout(ctx.input, ask.packQuestion(null));
    if (a.kind !== "answer") throw new Error("expected the rules' check");
    expect(a.pack!.found.join(" ")).toMatch(/peanut/i);
    expect(a.text).toBe(ask.RULES_FOUND_ANSWER);
    expect(a.basedOn).toEqual(["what you read off the pack", "NutriLens's fixed rules"]);
  });

  it("nothing found is said about the typed words only, never as a pass", async () => {
    const s = await person("off-clear@example.com", { conditions: [], sensitivities: ["peanut"], customAvoid: ["palm oil"] });
    const ctx = (await ra.askContext(s, { unlisted: { what: null } }, { pack: "Ingredients: rice, water, salt." }))!;
    const a = await ask.askAbout(ctx.input, ask.packQuestion(null));
    expect(a).toEqual({ kind: "answer", text: ask.RULES_CLEAR_ANSWER, basedOn: ["what you read off the pack", "NutriLens's fixed rules"], pack: { found: [], checkedFor: ctx.input.person.avoids } });
    expect(ctx.input.person.avoids.length).toBe(2);
    // A word on the avoid list is caught too.
    const oil = (await ra.askContext(s, { unlisted: { what: null } }, { pack: "Ingredients: rice, palm oil, salt." }))!;
    const b = await ask.askAbout(oil.input, ask.packQuestion(null));
    if (b.kind !== "answer") throw new Error("expected the rules' check");
    expect(b.pack!.found.join(" ")).toMatch(/palm oil/i);
  });

  it("a profile with nothing to avoid is told there was nothing to check for", async () => {
    const s = await person("off-nothing@example.com", { conditions: ["hypertension"], sensitivities: [], customAvoid: [] });
    const ctx = (await ra.askContext(s, { unlisted: { what: null } }, { pack: "Ingredients: wheat flour, peanuts." }))!;
    expect(await ask.askAbout(ctx.input, ask.packQuestion(null))).toMatchObject({ kind: "answer", text: ask.RULES_NOTHING_ANSWER, pack: { found: [], checkedFor: [] } });
  });

  it("a question without a pack reading has nobody to answer it", async () => {
    const s = await person("off-question@example.com", { conditions: [], sensitivities: ["peanut"], customAvoid: [] });
    const ctx = (await ra.askContext(s, { unlisted: { what: null } }))!;
    expect(await ask.askAbout(ctx.input, "Can I eat this every day?")).toEqual({ kind: "unavailable", text: ask.UNAVAILABLE_ANSWER });
  });
});
