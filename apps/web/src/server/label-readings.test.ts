import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assess, matchLabel, type HealthNeeds } from "@nutrilens/rules";
import { connect, eq, migrate, schema, type DbHandle } from "@nutrilens/db";
import { FIXTURE_READINGS, labelTextHash, needsReading, readLabelText } from "./label-reader";
import { mapOffProduct } from "./off-map";
import type { Session } from "./session";

/**
 * Label readings, against an in-memory Postgres (PGlite): a list in another language is
 * unreadable, then machine-read (allergens found, still not "checked"), then confirmed by staff
 * (read like any English list). The reader runs on fixtures: no network.
 */

process.env.JOBS_INLINE = "0";
process.env.LABEL_READER = "fixture";

const SPANISH = "Harina de trigo, azúcar, aceite vegetal (girasol), leche en polvo, cacahuetes, sal";
const FRENCH = "Farine de riz, sucre, huile de tournesol, sel";
const needs = (sensitivities: string[] = [], customAvoid: string[] = []): HealthNeeds => ({ conditions: [], sensitivities, customAvoid }) as unknown as HealthNeeds;

describe("the reader (pure)", () => {
  it("knows which lists need reading", () => {
    expect(needsReading(SPANISH)).toBe(true);
    expect(needsReading(FRENCH)).toBe(true);
    expect(needsReading("Wheat flour, sugar, salt")).toBe(false);
    expect(needsReading("")).toBe(false);
  });
  it("the hash covers the list and the may-contain text", () => {
    expect(labelTextHash(SPANISH, "")).toMatch(/^[0-9a-f]{64}$/);
    expect(labelTextHash(SPANISH, "")).not.toBe(labelTextHash(SPANISH, "Puede contener soja"));
    expect(labelTextHash(SPANISH, "")).not.toBe(labelTextHash(`${SPANISH}.`, ""));
  });
  it("reads nothing without a provider, an empty label, or a text it has no reading for", async () => {
    const label = { name: "Galletas", ingredientsText: SPANISH, mayContain: "" };
    expect(await readLabelText(label, "none")).toBeNull();
    expect(await readLabelText({ ...label, ingredientsText: "  " }, "fixture")).toBeNull();
    expect(await readLabelText({ ...label, ingredientsText: "Zucker, Milch" }, "fixture")).toBeNull();
    expect((await readLabelText(label, "fixture"))?.ingredientsEn).toBe(FIXTURE_READINGS[SPANISH]!.ingredientsEn);
  });
});

let h: DbHandle;
let catalogue: typeof import("./catalogue");
let readings: typeof import("./label-readings");
let reviewer: Session;

async function importProduct(gtin: string, name: string, ingredients: string) {
  const imp = mapOffProduct(gtin, {
    status: 1,
    product: {
      product_name: name,
      brands: "Test",
      categories_tags: ["en:biscuits"],
      product_quantity: 100,
      product_quantity_unit: "g",
      ingredients_text: ingredients,
      // 380 kcal: a believable biscuit (100 kcal would be "Data under review", Retest 1 N3).
      nutriments: { "energy-kcal_100g": 380, fat_100g: 1, "saturated-fat_100g": 0.5, sugars_100g: 1, salt_100g: 0.1 },
    },
  });
  await (await import("./external-import")).storeExternalProduct(h.db, imp!, "off");
  return `off-${gtin}`;
}

beforeAll(async () => {
  h = await connect();
  await migrate(h.db);
  (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
  catalogue = await import("./catalogue");
  readings = await import("./label-readings");
  await catalogue.seedDemoCatalogue(h.db);
  const [r] = await h.db.insert(schema.users).values({ email: "readings-reviewer@example.com", role: "reviewer" }).returning();
  reviewer = { sessionId: r!.id, userId: r!.id, role: "reviewer", onboarded: true, mfaFresh: true };
}, 60_000);

afterAll(async () => {
  await h.close();
});

describe("a Spanish list: unread, machine-read, confirmed", () => {
  let id: string;
  const label = { name: "Galletas", ingredientsText: SPANISH, mayContain: "" };

  it("unread: it can't be checked against an allergy", async () => {
    id = await importProduct("7501000000019", "Galletas", SPANISH);
    const p = (await catalogue.getProduct(id))!;
    expect(p.reading).toBeUndefined();
    expect(matchLabel(assess(p, needs(["milk"])))).toBe("Not enough data");
  });

  it("machine-read: the reading rides along, finds the allergens, and isn't a pass", async () => {
    const row = await readings.readAndStore(label);
    expect(row?.status).toBe("machine");
    expect(row?.language).toBe("Spanish");
    // Reading again doesn't replace it.
    expect((await readings.readAndStore(label))?.createdAt).toEqual(row?.createdAt);

    const p = (await catalogue.getProduct(id))!;
    // The stored text is untouched; the reading is found through the hash Postgres computes.
    expect(p.ingredients[0]).toBe("Harina de trigo");
    expect(p.reading?.ingredients).toEqual(["Wheat flour", "sugar", "vegetable oil (sunflower)", "milk powder", "peanuts", "salt"]);
    expect(p.notes.some((n) => /machine translation is used until NutriLens staff have checked it/.test(n))).toBe(true);
    expect(matchLabel(assess(p, needs(["milk"])))).toBe("Not suitable");
    expect(matchLabel(assess(p, needs([], ["groundnut"])))).toBe("Not suitable");
    const fish = assess(p, needs(["fish"]));
    expect(matchLabel(fish)).toBe("Not enough data");
    expect(fish.unchecked).toBe(true);
  });

  it("confirming needs staff, and a list that is really in English", async () => {
    const user: Session = { ...reviewer, role: "user" };
    const edited = { ingredientsEn: FIXTURE_READINGS[SPANISH]!.ingredientsEn, mayContainEn: "" };
    expect(await readings.reviewReading(user, id, "confirm", edited)).toEqual({ ok: false, error: "Staff only." });
    const stillSpanish = await readings.reviewReading(reviewer, id, "confirm", { ingredientsEn: SPANISH, mayContainEn: "" });
    expect(stillSpanish.ok).toBe(false);
    expect(await readings.reviewReading(reviewer, id, "confirm", { ingredientsEn: "  ", mayContainEn: "" })).toMatchObject({ ok: false });
    expect((await readings.getReading(SPANISH, ""))?.status).toBe("machine");
  });

  it("confirmed (with a correction): read like any English list", async () => {
    // The reviewer saw sesame on the pack that the reading missed, and a traces line.
    const corrected = "Wheat flour, sugar, vegetable oil (sunflower), milk powder, peanuts, sesame seeds, salt";
    expect(await readings.reviewReading(reviewer, id, "confirm", { ingredientsEn: corrected, mayContainEn: "May contain traces of egg" })).toEqual({ ok: true });
    const row = await readings.getReading(SPANISH, "");
    expect(row).toMatchObject({ status: "confirmed", ingredientsEn: corrected, reviewedBy: reviewer.userId });

    const p = (await catalogue.getProduct(id))!;
    expect(p.reading).toBeUndefined();
    expect(p.ingredients).toContain("sesame seeds");
    expect(p.mayContain).toBe("May contain traces of egg");
    expect(p.notes.some((n) => /translated from Spanish and checked by NutriLens staff/.test(n))).toBe(true);
    expect(matchLabel(assess(p, needs(["sesame"])))).toBe("Not suitable");
    expect(matchLabel(assess(p, needs(["egg"])))).toBe("Caution");
    // Now a clean result is a result: fish isn't in it. It is still "Check the pack" only because
    // nothing shows this Spanish record is the product sold in Nigeria (fix plan P0-01).
    const fish = assess(p, needs(["fish"]));
    const allergyLines = (a: typeof fish) => a.evidence.filter((e) => ["allergen", "trace", "possible", "custom_avoid", "missing_blocking"].includes(e.code));
    // The recipe warning is a data note, apart from the verdict (Retest 1 N4).
    expect(fish.status).toBe("scored");
    expect(fish.originUnconfirmed).toBe(true);
    expect(fish.evidence[0]?.code).toBe("data");
    expect(allergyLines(fish)).toEqual([]);
    expect(fish.unchecked).toBe(false);
    expect(assess({ ...p, origin: "nigeria" }, needs(["fish"])).status).toBe("scored");
    // "vegetable oil (sunflower)" names its oil: not a possible palm oil.
    expect(allergyLines(assess(p, needs([], ["palm oil"])))).toEqual([]);

    const [log] = await h.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "catalogue.reading_confirmed"));
    expect(log?.metadata).toMatchObject({ language: "Spanish", corrected: true });
  });

  it("the same text on another product has the same reading; edited text has none", async () => {
    const twin = await importProduct("7501000000026", "Galletas 200g", SPANISH);
    expect((await catalogue.getProduct(twin))!.ingredients).toContain("sesame seeds");
    const edited = await importProduct("7501000000033", "Galletas nuevas", `${SPANISH}, canela`);
    const p = (await catalogue.getProduct(edited))!;
    expect(p.reading).toBeUndefined();
    expect(p.ingredients[0]).toBe("Harina de trigo");
  });
});

describe("a rejected reading", () => {
  it("is ignored, and the text isn't read again", async () => {
    const id = await importProduct("3017620000003", "Biscuits de riz", FRENCH);
    await readings.readAndStore({ name: "Biscuits de riz", ingredientsText: FRENCH, mayContain: "" });
    expect((await catalogue.getProduct(id))!.reading?.mayContain).toBe("May contain traces of nuts");
    expect(await readings.reviewReading(reviewer, id, "reject", { ingredientsEn: "", mayContainEn: "" })).toEqual({ ok: true });
    const p = (await catalogue.getProduct(id))!;
    expect(p.reading).toBeUndefined();
    expect(p.ingredients[0]).toBe("Farine de riz");
    expect((await readings.readAndStore({ name: "Biscuits de riz", ingredientsText: FRENCH, mayContain: "" }))?.status).toBe("rejected");
  });
});

describe("products that never needed a reading", () => {
  it("are unchanged", async () => {
    const p = (await catalogue.getProduct("noodles"))!;
    expect(p.reading).toBeUndefined();
    expect(p.ingredients[0]).toBe("Wheat flour");
    expect((await catalogue.categoryProducts("instant-noodles")).length).toBeGreaterThan(0);
  });
});
