import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_RULES, LEXICONS, SIGNAL_LEXICONS, type AvoidWordReading, type WordLists } from "@nutrilens/rules";
import { connect, eq, migrate, schema, type DbHandle } from "@nutrilens/db";

/**
 * The profile side: what a person's own avoid words mean. Against an in-memory Postgres
 * (PGlite), with the word interpreter on fixtures (no network).
 */

process.env.JOBS_INLINE = "0";

let h: DbHandle;
let wi: typeof import("./word-interpreter");
const USER = "11111111-1111-4111-8111-111111111111";
const lists: WordLists = (l) => (l.kind === "sensitivity" ? LEXICONS[l.id] : SIGNAL_LEXICONS[l.id]);
const kinds = (rs: AvoidWordReading[]) => rs.map((r) => r.kind);
const stored = async () => (await h.db.select().from(schema.avoidWordMeanings)).sort((a, b) => a.word.localeCompare(b.word));

beforeAll(async () => {
  h = await connect();
  await migrate(h.db);
  (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
  wi = await import("./word-interpreter");
}, 60_000);

afterAll(async () => {
  await h.close();
});

describe("without an interpreter (the default)", () => {
  it("everything a model isn't needed for still works, and nothing is stored", async () => {
    delete process.env.WORD_INTERPRETER;
    const rs = await wi.readAvoidWords(USER, ["groundnut", "penut", "prawn", "diabetic", "cacahuete", "onion"]);
    expect(kinds(rs)).toEqual(["understood", "replace", "member", "condition", "unknown", "unknown"]);
    expect(await stored()).toEqual([]);
  });
});

describe("with the interpreter", () => {
  it("only words nothing else understands are put to it", async () => {
    process.env.WORD_INTERPRETER = "fixture";
    const rs = await wi.readAvoidWords(USER, ["groundnut", "penut", "prawn", "diabetic", "Cacahuete", "onion"]);
    expect(kinds(rs)).toEqual(["understood", "replace", "member", "condition", "replace", "unknown"]);
    expect(rs[4]).toEqual({ word: "Cacahuete", kind: "replace", suggest: "peanut", checkedAs: ["peanut"], why: "meaning" });
    // "onion" isn't in the fixtures: no answer, so nothing kept for it. The understood words
    // never went anywhere, so they aren't in the table either.
    expect((await stored()).map((r) => r.word)).toEqual(["cacahuete"]);
  });

  it("maps each kind of answer to something the form can offer", async () => {
    const rs = await wi.readAvoidWords(USER, ["ajinomoto", "chicharrón", "feta", "oignon", "sugar sickness", "junk food", "okra"]);
    expect(rs).toEqual([
      { word: "ajinomoto", kind: "replace", suggest: "msg", checkedAs: ["MSG (glutamates)"], why: "meaning" },
      // One item of a built-in group: offer the group by name.
      { word: "chicharrón", kind: "replace", suggest: "pork", checkedAs: ["pork"], why: "kind" },
      // One item of a ticked-box list: offer the tick box, as for "prawn".
      { word: "feta", kind: "member", sensitivity: "milk", label: "milk" },
      // A food NutriLens has no concept for, under its English label name.
      { word: "oignon", kind: "replace", suggest: "onion", checkedAs: [], why: "meaning" },
      { word: "sugar sickness", kind: "condition", condition: "diabetes", label: "diabetes" },
      { word: "junk food", kind: "unclear" },
      { word: "okra", kind: "unknown" },
    ]);
  });

  it("an answer is kept by the word alone, and counted when asked again", async () => {
    await wi.readAvoidWords("22222222-2222-4222-8222-222222222222", ["cacahuete"]);
    const [row] = await h.db.select().from(schema.avoidWordMeanings).where(eq(schema.avoidWordMeanings.word, "cacahuete"));
    expect(row).toMatchObject({ word: "cacahuete", model: "fixture", rulesVersion: DEFAULT_RULES.version, meaning: { kind: "concept", conceptId: "peanut", relation: "same" } });
    expect(row!.asked).toBeGreaterThanOrEqual(2);
    // No column could hold who asked.
    expect(Object.keys(row!).sort()).toEqual(["asked", "createdAt", "lastAskedAt", "meaning", "model", "rulesVersion", "word"]);
  });

  it("an answer from an older rules version is asked again", async () => {
    await h.db.update(schema.avoidWordMeanings).set({ rulesVersion: "2020.1.1", meaning: { kind: "unclear" } }).where(eq(schema.avoidWordMeanings.word, "cacahuete"));
    const [r] = await wi.readAvoidWords(USER, ["cacahuete"]);
    expect(r).toMatchObject({ kind: "replace", suggest: "peanut" });
  });

  it("past the hourly limit, unknown words are simply matched as written", async () => {
    const user = "33333333-3333-4333-8333-333333333333";
    for (let i = 0; i < 20; i++) await wi.readAvoidWords(user, [`zzword${String.fromCharCode(97 + i)}`]);
    await h.db.delete(schema.avoidWordMeanings).where(eq(schema.avoidWordMeanings.word, "ajinomoto"));
    expect((await wi.readAvoidWords(user, ["ajinomoto"]))[0]?.kind).toBe("unknown");
    // Cached answers don't count against the limit.
    expect((await wi.readAvoidWords(user, ["feta"]))[0]?.kind).toBe("member");
  });
});

describe("an answer that points at nothing real is dropped", () => {
  it("unknown concept ids fall back to matched-as-written", () => {
    expect(wi.toReading("x", { kind: "concept", conceptId: "not_a_concept", relation: "same" }, lists)).toEqual({ word: "x", kind: "unknown" });
  });
  it("an English name that is itself understood is read as that", () => {
    expect(wi.toReading("cacahuète", { kind: "food", english: "peanut" }, lists)).toEqual({ word: "cacahuète", kind: "replace", suggest: "peanut", checkedAs: ["peanut"], why: "meaning" });
    expect(wi.toReading("crevette", { kind: "food", english: "prawn" }, lists)).toEqual({ word: "crevette", kind: "member", sensitivity: "crustaceans", label: "crustaceans" });
  });
});
