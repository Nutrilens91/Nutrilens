import { describe, expect, it } from "vitest";
import { analyseIntake, dailyTargets, lowerIn, todaySoFar, type HealthNeeds, type Product, type TrackedEntry } from "../src";

/**
 * Personal food tracking (owner feedback 2026-12-05): "You have consumed approximately 100 g of
 * fat in the past 7 days. This is above your dietary target. Consider choosing products with
 * lower fat content."
 */

const needs = (conditions: string[] = [], sensitivities: string[] = []): HealthNeeds =>
  ({ conditions, sensitivities, customAvoid: [] }) as unknown as HealthNeeds;

const NOW = new Date("2026-12-05T18:00:00Z");
const daysAgo = (d: number, hour = 12) => new Date(Date.UTC(2026, 11, 5 - d, hour - 1));
const entry = (d: number, values: TrackedEntry["values"], productId = "indomie", productName = "Indomie Chicken"): TrackedEntry => ({
  eatenAt: daysAgo(d),
  productId,
  productName,
  scanId: `scan-${productId}`,
  values,
});

describe("daily targets follow the health profile", () => {
  it("general adult targets", () => {
    const t = dailyTargets(needs());
    expect(t.applies).toBe(true);
    expect(Object.fromEntries(t.list.map((x) => [x.nutrient, x.amount]))).toEqual({ salt_g: 5, sugars_g: 50, saturates_g: 20, fat_g: 70, energy_kcal: 2000 });
    expect(t.list.every((x) => !x.personal)).toBe(true);
  });
  it("lower salt with high blood pressure, saying why", () => {
    const salt = dailyTargets(needs(["hypertension"])).list.find((x) => x.nutrient === "salt_g")!;
    expect(salt).toMatchObject({ amount: 3.75, personal: true });
    expect(salt.why).toContain("your health profile includes high blood pressure");
  });
  it("lower sugar with diabetes, lower saturated fat with high cholesterol", () => {
    const t = dailyTargets(needs(["diabetes", "cholesterol"])).list;
    expect(t.find((x) => x.nutrient === "sugars_g")?.amount).toBe(25);
    expect(t.find((x) => x.nutrient === "saturates_g")?.amount).toBe(13);
  });
  it("no calorie target in pregnancy, and no adult targets at all for a baby", () => {
    expect(dailyTargets(needs(["pregnancy"])).list.some((x) => x.nutrient === "energy_kcal")).toBe(false);
    const baby = dailyTargets(needs(["infant"]));
    expect(baby.applies).toBe(false);
    expect(baby.list).toEqual([]);
    expect(analyseIntake([entry(1, { salt_g: 9 })], baby, { now: NOW }).nutrients).toEqual([]);
  });
});

describe("warnings over the past 7 days", () => {
  it("the feedback's example: fat above target, with the total, the day and a tip", () => {
    const r = analyseIntake([entry(1, { fat_g: 60 }), entry(1, { fat_g: 40 }, "chin", "Chin Chin")], dailyTargets(needs()), { now: NOW });
    const fat = r.nutrients.find((n) => n.target.nutrient === "fat_g")!;
    expect(fat.status).toBe("over");
    expect(r.nutrients[0]).toBe(fat); // over comes first
    expect(fat.message).toMatch(/^You've had about 100 g of fat in the past 7 days from the foods you logged\. On \w{3} 4 Dec it was 100 g: above your daily target of 70 g\./);
    expect(fat.message).toContain("Most of it came from Indomie Chicken (once, 60 g).");
    expect(fat.tip).toBe("Consider choosing products with less fat.");
  });
  it("is per day: 100 g of fat spread over 3 days is within a 70 g target", () => {
    const r = analyseIntake([entry(1, { fat_g: 35 }), entry(2, { fat_g: 35 }), entry(3, { fat_g: 30 })], dailyTargets(needs()), { now: NOW });
    const fat = r.nutrients.find((n) => n.target.nutrient === "fat_g")!;
    expect(fat.status).toBe("ok");
    expect(fat.tip).toBeNull();
  });
  it("uses the personal target: 4.2 g of salt is over for high blood pressure, near for everyone else", () => {
    const log = [entry(0, { salt_g: 4.2 })];
    expect(analyseIntake(log, dailyTargets(needs(["hypertension"])), { now: NOW }).nutrients.find((n) => n.target.nutrient === "salt_g")?.status).toBe("over");
    expect(analyseIntake(log, dailyTargets(needs()), { now: NOW }).nutrients.find((n) => n.target.nutrient === "salt_g")?.status).toBe("near");
  });
  it("counts several days over, and says 'at least' when a label is missing the value", () => {
    const r = analyseIntake([entry(1, { salt_g: 6 }), entry(2, { salt_g: 5.5 }), entry(3, { salt_g: null })], dailyTargets(needs()), { now: NOW });
    const salt = r.nutrients.find((n) => n.target.nutrient === "salt_g")!;
    expect(salt.overDays).toHaveLength(2);
    expect(salt.lowerBound).toBe(true);
    expect(salt.message).toContain("You've had at least 11.5 g of salt");
    expect(salt.message).toContain("On 2 of the 2 days you logged it went over, reaching 6 g");
  });
  it("gives the week's chart its days: seven Nigerian calendar days ending today, and each day's amount", () => {
    // 23:30 UTC on 28 Nov is 00:30 on 29 Nov in Lagos: the first of the seven days, so it counts.
    const first = { ...entry(6, { fat_g: 10 }), eatenAt: new Date("2026-11-28T23:30:00Z") };
    // Earlier the same evening is still 28 Nov in Lagos: an eighth day, left out.
    const eighth = { ...entry(7, { fat_g: 99 }), eatenAt: new Date("2026-11-28T20:00:00Z") };
    const r = analyseIntake([first, eighth, entry(1, { fat_g: 60 }), entry(1, { fat_g: 40 }), entry(0, { fat_g: 5 })], dailyTargets(needs()), { now: NOW });
    expect(r.dayKeys).toEqual(["2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"]);
    expect(r.count).toBe(4);
    expect(r.nutrients.find((n) => n.target.nutrient === "fat_g")?.daily).toEqual([
      { day: "2026-11-29", amount: 10 },
      { day: "2026-12-04", amount: 100 },
      { day: "2026-12-05", amount: 5 },
    ]);
  });
  it("leaves out entries older than the period and from the future", () => {
    const r = analyseIntake([entry(9, { sugars_g: 90 }), { ...entry(0, { sugars_g: 90 }), eatenAt: new Date(NOW.getTime() + 3600_000) }], dailyTargets(needs()), { now: NOW });
    expect(r.count).toBe(0);
    expect(r.nutrients.every((n) => n.status === "no_data")).toBe(true);
  });
});

describe("patterns", () => {
  it("names products logged often, and compares with the week before", () => {
    const log = [
      entry(1, { sugars_g: 10 }, "malt", "Malta Guinness"),
      entry(2, { sugars_g: 10 }, "malt", "Malta Guinness"),
      entry(3, { sugars_g: 10 }, "malt", "Malta Guinness"),
      entry(9, { sugars_g: 30 }, "coke", "Coca-Cola"),
      entry(10, { sugars_g: 30 }, "coke", "Coca-Cola"),
    ];
    const r = analyseIntake(log, dailyTargets(needs()), { now: NOW });
    expect(r.frequent[0]).toMatchObject({ productName: "Malta Guinness", times: 3 });
    expect(r.patterns).toContain("You logged Malta Guinness 3 times in the past 7 days.");
    expect(r.patterns).toContain("Your sugar per day logged is down 67% on the 7 days before. Well done.");
  });
});

describe("today so far", () => {
  it("adds up today's entries (Nigerian time) against each target", () => {
    const late = { ...entry(0, { salt_g: 3 }), eatenAt: new Date("2026-12-04T23:30:00Z") }; // 00:30 on 5 Dec in Lagos
    const t = todaySoFar([late, entry(0, { salt_g: 2.5 }), entry(1, { salt_g: 9 })], dailyTargets(needs()), NOW);
    expect(t.find((x) => x.target.nutrient === "salt_g")).toMatchObject({ amount: 5.5, status: "over" });
  });
});

describe("lower-in-a-nutrient options are as safe as better options", () => {
  const p = (id: string, o: Partial<Product> = {}): Product => ({
    id,
    name: id,
    brand: "Test",
    categoryId: "noodles",
    categoryName: "Noodles",
    kind: "food",
    packSize: 70,
    verified: true,
    completeness: 6,
    ingredients: ["Wheat flour", "Palm oil"],
    mayContain: "",
    nutr: { energy_kcal: 440, fat_g: 18, saturates_g: 8, sugars_g: 2, salt_g: 1 },
    ...o,
  });
  const logged = p("logged", { nutr: { energy_kcal: 460, fat_g: 20, saturates_g: 9, sugars_g: 3, salt_g: 3.2 } });
  const low = p("low", { nutr: { energy_kcal: 350, fat_g: 3, saturates_g: 1, sugars_g: 2, salt_g: 0.8 } });
  const lower = p("lower", { nutr: { energy_kcal: 350, fat_g: 3, saturates_g: 1, sugars_g: 2, salt_g: 0.5 } });
  const crayfish = p("crayfish", { ingredients: ["Wheat flour", "Crayfish"], nutr: { energy_kcal: 350, fat_g: 3, saturates_g: 1, sugars_g: 2, salt_g: 0.3 } });
  const notMuchLower = p("same", { nutr: { energy_kcal: 350, fat_g: 3, saturates_g: 1, sugars_g: 2, salt_g: 2.9 } });
  const otherCategory = p("rice", { categoryId: "rice", nutr: { energy_kcal: 350, fat_g: 1, saturates_g: 0.2, sugars_g: 0, salt_g: 0 } });
  const all = [logged, low, lower, crayfish, notMuchLower, otherCategory];

  it("same category, clearly lower, lowest first", () => {
    expect(lowerIn(logged, all, needs(), "salt_g").map((x) => x.product.id)).toEqual(["crayfish", "lower"]);
  });
  it("never offers a product that fails the person's allergy checks", () => {
    expect(lowerIn(logged, all, needs([], ["crustaceans"]), "salt_g").map((x) => x.product.id)).toEqual(["lower", "low"]);
  });
  it("nothing to offer when the logged product has no value for the nutrient", () => {
    expect(lowerIn(p("x", { nutr: { energy_kcal: 1, fat_g: 1, saturates_g: 1, sugars_g: 1, salt_g: null } }), all, needs(), "salt_g")).toEqual([]);
  });
});
