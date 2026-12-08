import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, migrate, type DbHandle } from "@nutrilens/db";

/**
 * Check from a label photo (label-check.ts) and Explain this result (explain.ts), against an
 * in-memory Postgres (PGlite) for the published rules, with the explainer on fixtures (no network).
 */

process.env.JOBS_INLINE = "0";
process.env.RESULT_EXPLAINER = "fixture";

let h: DbHandle;
let lc: typeof import("./label-check");
let ex: typeof import("./explain");
let ai: typeof import("./ai");

const PEANUT = { conditions: [], sensitivities: ["peanut"], customAvoid: [] } as const;
const NONE = { conditions: [], sensitivities: [], customAvoid: [] } as const;

const LABEL = {
  name: "Coconut Cookies",
  brand: "Test Bakery",
  packSize: "100",
  ingredientsText: "Wheat flour, sugar, peanuts (12%), palm oil, salt, raising agent (E500), emulsifier (soy lecithin)",
  basis: "100g",
  energyKcal: "480",
  fat: "22",
  saturates: "9",
  sugars: "24",
  salt: "0.7",
  carbs: "60",
  protein: "9",
};

beforeAll(async () => {
  h = await connect();
  await migrate(h.db);
  (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
  lc = await import("./label-check");
  ex = await import("./explain");
  ai = await import("./ai");
}, 60_000);

afterAll(async () => {
  await h.close();
});

describe("the AI model", () => {
  it("is Claude Haiku 5.5 unless AI_MODEL names another Claude model", () => {
    delete process.env.AI_MODEL;
    expect(ai.aiModel()).toBe("claude-haiku-5-5");
    process.env.AI_MODEL = "claude-sonnet-5-5";
    expect(ai.aiModel()).toBe("claude-sonnet-5-5");
    process.env.AI_MODEL = "gpt-5; rm -rf";
    expect(ai.aiModel()).toBe("claude-haiku-5-5");
    delete process.env.AI_MODEL;
  });
});

describe("label check", () => {
  it("what was read travels in the address and comes back the same", () => {
    const href = lc.checkHref(LABEL, ["sugars"], { read: "1" });
    const sp = Object.fromEntries(new URL(href, "http://x").searchParams);
    expect(lc.fieldsFrom(sp)).toEqual(LABEL);
    expect(lc.lowFrom(sp)).toEqual(["sugars"]);
    // Only known fields: anything else in the address is ignored.
    expect(lc.lowFrom({ low: "sugars,evil" })).toEqual(["sugars"]);
    expect(lc.fieldsFrom({ evil: "x", name: "A" })).toEqual({ name: "A" });
  });

  it("runs the same rules as a catalogue product: a declared peanut allergy is Not suitable", async () => {
    const built = lc.provisionalProduct(LABEL);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.product.verified).toBe(false);
    expect(built.product.allergensReviewed).toBe(false);
    expect(built.product.notes[0]).toMatch(/Read from your photo/);
    const r = await lc.assessLabel(built.product, PEANUT);
    expect(r.assessment.status).toBe("not_suitable");
    expect(r.assessment.evidence.some((e) => e.code === "allergen")).toBe(true);
  });

  it("a 'may contain' line is a trace, not a conflict", async () => {
    const built = lc.provisionalProduct({ ...LABEL, ingredientsText: "Wheat flour, sugar, palm oil, salt", mayContain: "May contain peanuts" });
    if (!built.ok) throw new Error(built.errors.join());
    const r = await lc.assessLabel(built.product, PEANUT);
    expect(r.assessment.status).not.toBe("not_suitable");
    expect(r.assessment.evidence.some((e) => e.code === "trace")).toBe(true);
  });

  it("no ingredients read: never 'no conflicts' for an allergy", async () => {
    const built = lc.provisionalProduct({ ...LABEL, ingredientsText: undefined });
    if (!built.ok) throw new Error(built.errors.join());
    const r = await lc.assessLabel(built.product, PEANUT);
    expect(["insufficient", "caution"]).toContain(r.assessment.status);
  });

  it("missing name and brand don't stop a check; a misread number does", () => {
    expect(lc.provisionalProduct({ ...LABEL, name: undefined, brand: undefined }).ok).toBe(true);
    const bad = lc.provisionalProduct({ ...LABEL, sugars: "2,4,0" });
    expect(bad.ok).toBe(false);
  });

  it("an impossible label (sugar above carbohydrate) gets no score", async () => {
    const built = lc.provisionalProduct({ ...LABEL, sugars: "240" });
    if (!built.ok) throw new Error(built.errors.join());
    expect(built.product.dataIssues?.length).toBeGreaterThan(0);
    const r = await lc.assessLabel(built.product, NONE);
    expect(r.assessment.score).toBeNull();
  });
});

describe("explain this result", () => {
  async function input() {
    const built = lc.provisionalProduct(LABEL);
    if (!built.ok) throw new Error(built.errors.join());
    const r = await lc.assessLabel(built.product, PEANUT);
    return ex.explainInput(r.product, r.assessment, r.generalScore);
  }

  it("sends the label facts and the verdict, nothing else about the person", async () => {
    const i = await input();
    expect(Object.keys(i).sort()).toEqual(["generalScore", "product", "verdict"]);
    expect(i.verdict.label).toBe("Not suitable");
    expect(i.product.readFromPhoto).toBe(true);
    expect(JSON.stringify(i)).not.toMatch(/userId|email|@/);
  });

  it("drops a point with a number that isn't in the data, keeps the rest", async () => {
    const e = await ex.explainResult(await input());
    expect(e).not.toBeNull();
    expect(e!.summary).toMatch(/Not suitable/);
    expect(e!.points.join(" ")).not.toMatch(/999/);
    expect(e!.points).toHaveLength(1);
    expect(e!.ingredients[0]?.name).toBe("Wheat flour");
  });

  it("no explanation when the summary invents a number", async () => {
    const i = await input();
    expect(ex.grounded(i, { summary: "Has 31 g of sugar.", points: [], ingredients: [] }, "m")).toBeNull();
    expect(ex.grounded(i, { summary: "Has 24 g of sugar per 100 g.", points: [], ingredients: [] }, "m")?.summary).toBe("Has 24 g of sugar per 100 g.");
  });

  it("only explains ingredients that are on the list", async () => {
    const i = await input();
    const e = ex.grounded(
      i,
      {
        summary: "Not suitable for you.",
        points: [],
        ingredients: [
          { name: "soy lecithin", text: "An emulsifier from soya." },
          { name: "aspartame", text: "A sweetener." },
        ],
      },
      "m",
    );
    expect(e?.ingredients.map((x) => x.name)).toEqual(["soy lecithin"]);
  });
});
