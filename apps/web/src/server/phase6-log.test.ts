import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, migrate, schema, withSystem, type DbHandle } from "@nutrilens/db";
import { amountLabel, clampPacks, clampQuantity, estimateFor, formatNutrient } from "@/lib/intake-view";
import { seedDemoCatalogue } from "./catalogue";
import { csvCell, logToCsv, parseEatenAt, parseLogForm, parseLogJson, parseLogUpdate, toGrams, toLocalInput, totalsFor } from "./log";
import type { Session } from "./session";

const NOW = new Date("2026-11-16T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const NUTR = { sugars_g: 3, fat_g: 18, saturates_g: 8, salt_g: 2.8, energy_kcal: 460 };

describe("amounts and estimates (F13)", () => {
  it("steps in quarter packs, clamped to [¼, 3]", () => {
    expect(clampPacks(1)).toBe(1);
    expect(clampPacks(1.1)).toBe(1);
    expect(clampPacks(1.2)).toBe(1.25);
    expect(clampPacks(0)).toBe(0.25);
    expect(clampPacks(9)).toBe(3);
    expect(clampPacks(Number.NaN)).toBe(1);
  });

  it("clamps grams to (0, 3 packs] and uses 100 g when there's no pack size", () => {
    expect(clampQuantity(500, 70)).toBe(210);
    expect(clampQuantity(0, 70)).toBeNull();
    expect(clampQuantity(-5, 70)).toBeNull();
    expect(clampQuantity(Number.POSITIVE_INFINITY, 70)).toBeNull();
    expect(clampQuantity(1000, 0)).toBe(300);
    expect(toGrams({ packs: 0.5 }, 70)).toBe(35);
    expect(toGrams({ packs: 10 }, 70)).toBe(210);
    expect(toGrams({ packs: 1 }, 0)).toBe(100);
    expect(toGrams({ grams: 50 }, 70)).toBe(50);
  });

  it("estimates from the per-100 values; missing values make it a lower bound", () => {
    expect(estimateFor({ packSize: 70, nutr: NUTR }, 70)).toEqual({ quantity: 70, sugars_g: 2.1, salt_g: 1.96, energy_kcal: 322, carbs_g: null, fat_g: 12.6, saturates_g: 5.6, hasGaps: false });
    const gap = estimateFor({ packSize: 330, nutr: { ...NUTR, salt_g: null } }, 330);
    expect(gap.salt_g).toBeNull();
    expect(gap.hasGaps).toBe(true);
    // No pack size on record: no crash, 100 g "packs".
    expect(estimateFor({ packSize: 0, nutr: NUTR }, 100).energy_kcal).toBe(460);
  });

  it("labels amounts in packs, or grams when they don't fit a quarter", () => {
    expect(amountLabel(70, 70, "food")).toBe("1 pack (70 g)");
    expect(amountLabel(35, 70, "food")).toBe("½ pack (35 g)");
    expect(amountLabel(122.5, 70, "food")).toBe("1¾ packs (122.5 g)");
    expect(amountLabel(50, 70, "food")).toBe("50 g");
    expect(amountLabel(150, 0, "drink")).toBe("150 ml");
    expect(formatNutrient(2.14, "g", true)).toBe("at least 2.1 g");
    expect(formatNutrient(321.6, "kcal", false)).toBe("322 kcal");
    expect(formatNutrient(null, "g", false)).toBe("—");
  });
});

describe("input validation (POST/PATCH /api/log)", () => {
  const clientId = randomUUID();
  const scanId = randomUUID();

  it("accepts exactly { clientId, scanId, quantity, eatenAt? }", () => {
    expect(parseLogJson({ clientId, scanId, quantity: 70 }, NOW)).toEqual({ clientId, scanId, amount: { grams: 70 }, eatenAt: undefined });
    const r = parseLogJson({ clientId, scanId, quantity: 35, eatenAt: "2026-11-16T08:30:00.000Z" }, NOW);
    expect(r?.eatenAt?.toISOString()).toBe("2026-11-16T08:30:00.000Z");
  });

  it("refuses bad ids, numbers, extra fields and client-sent estimates", () => {
    for (const bad of [
      null,
      [],
      "x",
      { clientId: "nope", scanId, quantity: 70 },
      { clientId, scanId: "1 OR 1=1", quantity: 70 },
      { clientId, scanId, quantity: 0 },
      { clientId, scanId, quantity: -1 },
      { clientId, scanId, quantity: "70" },
      { clientId, scanId, quantity: Number.NaN },
      { clientId, scanId, quantity: 1e9 },
      { clientId, scanId, quantity: 70, sugarsG: 0 },
      { clientId, scanId, quantity: 70, eatenAt: "yesterday" },
    ])
      expect(parseLogJson(bad, NOW)).toBeNull();
  });

  it("time: not more than a few minutes ahead, not older than a year", () => {
    expect(parseEatenAt(undefined, NOW)).toBeUndefined();
    expect(parseEatenAt("", NOW)).toBeUndefined();
    expect(parseEatenAt(new Date(NOW.getTime() + 2 * 60_000).toISOString(), NOW)).toBeInstanceOf(Date);
    expect(parseEatenAt(new Date(NOW.getTime() + 10 * 60_000).toISOString(), NOW)).toBeNull();
    expect(parseEatenAt(new Date(NOW.getTime() - 300 * DAY).toISOString(), NOW)).toBeInstanceOf(Date);
    expect(parseEatenAt(new Date(NOW.getTime() - 400 * DAY).toISOString(), NOW)).toBeNull();
    expect(parseEatenAt("2026-13-45T99:99:00Z", NOW)).toBeNull();
    expect(parseEatenAt(12345, NOW)).toBeNull();
    // datetime-local from the no-JavaScript form is Nigerian time (UTC+1).
    expect(parseEatenAt("2026-11-16T09:15", NOW)?.toISOString()).toBe("2026-11-16T08:15:00.000Z");
    expect(toLocalInput(new Date("2026-11-16T08:15:00Z"))).toBe("2026-11-16T09:15");
  });

  it("the plain form uses packs; edits need a valid amount or time", () => {
    expect(parseLogForm({ clientId, scanId, packs: "1.5" }, NOW)?.amount).toEqual({ packs: 1.5 });
    expect(parseLogForm({ clientId, scanId, packs: "abc" }, NOW)).toBeNull();
    expect(parseLogForm({ clientId, scanId: "", packs: "1" }, NOW)).toBeNull();
    expect(parseLogUpdate({ quantity: 35 }, NOW)).toEqual({ amount: { grams: 35 } });
    expect(parseLogUpdate({ packs: "0.75", eatenAt: "2026-11-15T20:00" }, NOW)?.amount).toEqual({ packs: 0.75 });
    expect(parseLogUpdate({}, NOW)).toBeNull();
    expect(parseLogUpdate({ quantity: -3 }, NOW)).toBeNull();
    expect(parseLogUpdate({ eatenAt: "2020-01-01T00:00:00Z" }, NOW)).toBeNull();
  });
});

describe("insights totals (F14)", () => {
  const e = (daysAgo: number, sugarsG: number | null, saltG: number | null, energyKcal: number | null) => ({
    eatenAt: new Date(NOW.getTime() - daysAgo * DAY),
    sugarsG,
    saltG,
    energyKcal,
  });
  const entries = [e(1, 2.1, 2, 322), e(3, 39.6, null, 205), e(10, 2.1, 2, 322), e(40, 100, 100, 100)];

  it("sums 7- and 30-day windows with a per-day average", () => {
    const week = totalsFor(entries, 7, NOW);
    expect(week.count).toBe(2);
    expect(week.sugars).toEqual({ total: 41.7, perDay: 6, lowerBound: false });
    expect(week.kcal).toEqual({ total: 527, perDay: 75, lowerBound: false });
    const month = totalsFor(entries, 30, NOW);
    expect(month.count).toBe(3);
    expect(month.sugars.total).toBe(43.8);
  });

  it("marks a total as a lower bound when any entry is missing that value", () => {
    const week = totalsFor(entries, 7, NOW);
    expect(week.salt).toEqual({ total: 2, perDay: 0.3, lowerBound: true });
    const none = totalsFor([e(1, null, null, null)], 7, NOW);
    expect(none.sugars).toEqual({ total: null, perDay: null, lowerBound: true });
    expect(totalsFor([], 7, NOW).count).toBe(0);
  });
});

describe("CSV export (F14)", () => {
  it("neutralises spreadsheet formulas and quotes separators", () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell(null)).toBe("");
    const csv = logToCsv([
      {
        id: "1",
        eatenAt: new Date("2026-11-16T08:00:00Z"),
        productId: "noodles",
        productName: "-cmd|' /C calc'!A0",
        quantity: 70,
        unit: "g",
        sugarsG: 2.1,
        saltG: null,
        energyKcal: 322,
        hasGaps: true,
        scanId: null,
      },
    ]);
    expect(csv.split("\r\n")[0]).toBe("id,eaten_at,product_id,product_name,quantity,unit,sugars_g,salt_g,energy_kcal,missing_values,scan_id,carbs_g,fat_g,saturates_g");
    expect(csv).toContain("1,2026-11-16T08:00:00.000Z,noodles,'-cmd|' /C calc'!A0,70,g,2.1,,322,yes,");
  });
});

// ---------------------------------------------------------------- the real data layer on an in-memory database

describe("data layer: history, saved, log (in-memory Postgres)", () => {
  let h: DbHandle;
  let dal: typeof import("./dal");
  let amaka: Session;
  let tunde: Session;

  beforeAll(async () => {
    h = await connect();
    await migrate(h.db);
    await seedDemoCatalogue(h.db);
    (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
    dal = await import("./dal");
    const mk = async (email: string): Promise<Session> => {
      const [u] = await h.db.insert(schema.users).values({ email, ageConfirmedAt: new Date(), onboardedAt: new Date() }).returning();
      return { sessionId: randomUUID(), userId: u!.id, role: "user", onboarded: true, mfaFresh: false };
    };
    amaka = await mk("amaka@example.com");
    tunde = await mk("tunde@example.com");
  }, 60_000);

  afterAll(async () => {
    (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = undefined;
    await h?.close();
  });

  async function scanOf(s: Session, productId: string): Promise<string> {
    const r = await dal.createScan(s, productId, "search");
    if (typeof r === "string") throw new Error(r);
    return r.scanId;
  }

  it("logs once per client id, computes estimates on the server, and ties the entry to the scan (B2, W6)", async () => {
    const scanId = await scanOf(amaka, "noodles");
    const clientId = randomUUID();
    const first = await dal.createLog(amaka, { clientId, scanId, amount: { grams: 70 } });
    expect(first).toMatchObject({ created: true });
    const again = await dal.createLog(amaka, { clientId, scanId, amount: { grams: 9999 } });
    expect(again).toEqual({ id: (first as { id: string }).id, created: false });
    const entries = await dal.listLogsForScan(amaka, scanId);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ productName: "Chicken Instant Noodles", quantity: 70, sugarsG: 2.1, saltG: 1.96, energyKcal: 322, hasGaps: false });
    // More than 3 packs is clamped.
    const big = await dal.createLog(amaka, { clientId: randomUUID(), scanId, amount: { grams: 1000 } });
    expect((await dal.getMyLog(amaka, (big as { id: string }).id))?.quantity).toBe(210);
  });

  it("gaps on the label are stored as unknown, not zero", async () => {
    const scanId = await scanOf(amaka, "maltC");
    const r = await dal.createLog(amaka, { clientId: randomUUID(), scanId, amount: { packs: 1 } });
    const entry = await dal.getMyLog(amaka, (r as { id: string }).id);
    expect(entry).toMatchObject({ quantity: 330, saltG: null, hasGaps: true, kind: "drink" });
  });

  it("someone else's scan or entry is 'not found' (row-level security)", async () => {
    const scanId = await scanOf(amaka, "malt");
    expect(await dal.createLog(tunde, { clientId: randomUUID(), scanId, amount: { grams: 330 } })).toBe("not_found");
    const mine = await dal.createLog(amaka, { clientId: randomUUID(), scanId, amount: { grams: 330 } });
    const id = (mine as { id: string }).id;
    expect(await dal.getMyLog(tunde, id)).toBeNull();
    expect(await dal.updateLog(tunde, id, { amount: { grams: 1 } })).toBe("not_found");
    expect(await dal.deleteLog(tunde, id)).toBe(false);
    expect(await dal.getMyLog(amaka, id)).not.toBeNull();
    // A replayed client id from another account doesn't reveal or reuse the first account's entry.
    expect(await dal.listMyLogs(tunde)).toEqual([]);
  });

  it("edits recompute the estimates; deletes remove the entry", async () => {
    const scanId = await scanOf(amaka, "noodlesC");
    const r = await dal.createLog(amaka, { clientId: randomUUID(), scanId, amount: { packs: 1 } });
    const id = (r as { id: string }).id;
    const when = new Date(Date.now() - 2 * DAY);
    expect(await dal.updateLog(amaka, id, { amount: { packs: 0.5 }, eatenAt: when })).toBe("updated");
    const e = await dal.getMyLog(amaka, id);
    expect(e).toMatchObject({ quantity: 40, energyKcal: 144, sugarsG: 1 });
    expect(e?.eatenAt.toISOString()).toBe(when.toISOString());
    expect(await dal.deleteLog(amaka, id)).toBe(true);
    expect(await dal.getMyLog(amaka, id)).toBeNull();
  });

  it("insights and CSV cover only my entries", async () => {
    const entries = await dal.listMyLogs(amaka);
    const week = dal.totalsFor(entries, 7);
    expect(week.count).toBe(entries.length);
    expect(week.salt.lowerBound).toBe(true); // the Zero Sugar Malt has no salt value
    const csv = await dal.myLogCsv(amaka);
    expect(csv.trim().split("\r\n")).toHaveLength(entries.length + 1);
    expect(await dal.myLogCsv(tunde)).toBe("id,eaten_at,product_id,product_name,quantity,unit,sugars_g,salt_g,energy_kcal,missing_values,scan_id,carbs_g,fat_g,saturates_g\r\n");
  });

  it("saves and unsaves products, privately", async () => {
    expect(await dal.setSaved(amaka, "noodlesB", true)).toEqual({ productId: "noodlesB", saved: true });
    expect(await dal.setSaved(amaka, "noodlesB", true)).toEqual({ productId: "noodlesB", saved: true }); // twice is fine
    expect(await dal.setSaved(amaka, "does-not-exist", true)).toBe("not_found");
    expect(await dal.setSaved(amaka, "../etc", true)).toBe("not_found");
    expect(await dal.isSaved(amaka, "noodlesB")).toBe(true);
    expect(await dal.isSaved(tunde, "noodlesB")).toBe(false);
    const saved = await dal.listMySaved(amaka);
    expect(saved.map((x) => x.productId)).toEqual(["noodlesB"]);
    expect(saved[0]).toMatchObject({ name: "Low-Salt Chicken Noodles", listed: true, lastScanId: null });
    expect(await dal.listMySaved(tunde)).toEqual([]);
    expect(await dal.setSaved(amaka, "noodlesB", false)).toEqual({ productId: "noodlesB", saved: false });
    expect(await dal.isSaved(amaka, "noodlesB")).toBe(false);
  });

  it("history pages through every scan exactly once, newest first", async () => {
    const s = tunde;
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push(await scanOf(s, i % 2 ? "malt" : "noodles"));
    const seen: string[] = [];
    let before: string | undefined;
    for (let page = 0; page < 10; page++) {
      const r = await dal.listMyScansPage(s, { limit: 3, before });
      seen.push(...r.items.map((x) => x.id));
      if (!r.next) break;
      before = r.next;
    }
    expect(seen).toHaveLength(7);
    expect(new Set(seen)).toEqual(new Set(ids));
    expect(seen[0]).toBe(ids[6]);
    // Garbage cursors are ignored (first page), never passed to SQL.
    expect((await dal.listMyScansPage(s, { limit: 3, before: "'; DROP TABLE scans; --" })).items[0]?.id).toBe(ids[6]);
    expect((await dal.listMyScans(amaka)).every((x) => !ids.includes(x.id))).toBe(true);
  });

  it("the data export includes saved products, the log and notifications", async () => {
    await dal.setSaved(amaka, "malt", true);
    await withSystem(h.db, (tx) =>
      tx.insert(schema.notifications).values({ userId: amaka.userId, kind: "safety_alert", title: "Check this", body: "Rules changed.", href: "/history" }),
    );
    const data = await dal.exportMyData(amaka);
    expect(data?.savedProducts.map((x) => x.productId)).toEqual(["malt"]);
    expect(data?.consumptionLog.length).toBeGreaterThan(0);
    expect(data?.notifications).toEqual([expect.objectContaining({ kind: "safety_alert", title: "Check this" })]);
    const other = await dal.exportMyData(tunde);
    expect(other?.savedProducts).toEqual([]);
    expect(other?.consumptionLog).toEqual([]);
    expect(other?.notifications).toEqual([]);
  });
});
