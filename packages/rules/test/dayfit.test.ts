import { describe, expect, it } from "vitest";
import { dailyTargets, dayFit, personalKcal, portionChoices, type HealthNeeds, type Nutrients } from "../src";

/** The prototype's example: a 70 g pack of instant noodles with 2.4 g of salt, 6 g of saturated fat and 320 kcal. */
const NOODLES: Nutrients = { energy_kcal: 320 / 0.7, fat_g: 18, saturates_g: 6 / 0.7, sugars_g: 2.1, salt_g: 2.4 / 0.7 };
const ME: HealthNeeds = {
  conditions: ["hypertension"],
  sensitivities: ["peanut"],
  about: { age: 42, sex: "female", heightCm: 168, weightKg: 81, goal: "lose", activity: "moderate" },
};
const pack = (kind: "food" | "drink" = "food") => portionChoices({ kind, packSize: 70, servingSize: null, categoryId: "noodles" });

describe("daily limits from About you", () => {
  it("works out calories from age, size, activity and goal", () => {
    expect(personalKcal(ME.about)).toBe(1800);
    const kcal = dailyTargets(ME).list.find((t) => t.nutrient === "energy_kcal")!;
    expect(kcal).toMatchObject({ amount: 1800, personal: true });
  });
  it("keeps the general 2,000 kcal when a number is missing", () => {
    expect(personalKcal({ age: 42, sex: "female" })).toBeNull();
    expect(dailyTargets({ ...ME, about: { age: 42 } }).list.find((t) => t.nutrient === "energy_kcal")!.amount).toBe(2000);
  });
  it("never sets a weight-loss target below the floor", () => {
    expect(personalKcal({ age: 80, sex: "female", heightCm: 150, weightKg: 40, goal: "lose", activity: "low" })).toBe(1200);
  });
  it("sits between the two formulas when sex isn't given", () => {
    const base = { age: 30, heightCm: 170, weightKg: 70 } as const;
    const f = personalKcal({ ...base, sex: "female" })!;
    const m = personalKcal({ ...base, sex: "male" })!;
    const x = personalKcal(base)!;
    expect(x).toBeGreaterThanOrEqual(f);
    expect(x).toBeLessThanOrEqual(m);
  });
  it("gives a child limits for their age, and a toddler none", () => {
    const tobi = dailyTargets({ conditions: [], sensitivities: [], about: { age: 6 } });
    expect(tobi.list.find((t) => t.nutrient === "salt_g")).toMatchObject({ amount: 3, personal: true, basis: "for a child of 6" });
    expect(dailyTargets({ conditions: [], sensitivities: [], about: { age: 1 } }).applies).toBe(false);
  });
  it("lets a condition lower a child's limit but never raise it", () => {
    const t = dailyTargets({ conditions: ["hypertension", "diabetes"], sensitivities: [], about: { age: 6 } }).list;
    expect(t.find((x) => x.nutrient === "salt_g")!.amount).toBe(3);
    expect(t.find((x) => x.nutrient === "sugars_g")!.amount).toBe(19);
    const teen = dailyTargets({ conditions: ["hypertension"], sensitivities: [], about: { age: 15 } }).list;
    expect(teen.find((x) => x.nutrient === "salt_g")).toMatchObject({ amount: 3.75, basis: "lowered for high blood pressure" });
  });
});

describe("portion choices", () => {
  it("offers half, one and two of a pack eaten in one go", () => {
    const c = pack();
    expect(c.choices.map((x) => [x.label, x.amount])).toEqual([["Half pack", 35], ["1 pack", 70], ["2 packs", 140]]);
    expect(c.initial).toBe(1);
  });
  it("uses the label's serving for a big pack, and plain amounts without one", () => {
    expect(portionChoices({ kind: "food", packSize: 500, servingSize: 30, categoryId: "breakfast-cereals" }).choices.map((x) => x.amount)).toEqual([30, 60, 90]);
    expect(portionChoices({ kind: "drink", packSize: 1500, servingSize: null, categoryId: "soft-drinks" }).choices.map((x) => x.label)).toEqual(["125 ml", "250 ml", "500 ml"]);
    expect(portionChoices({ kind: "food", packSize: 900, servingSize: null, categoryId: "uncategorised" }).choices.map((x) => x.label)).toEqual(["50 g", "100 g", "200 g"]);
  });
  it("uses a typical portion where 100 g is an amount nobody has", () => {
    const c = portionChoices({ kind: "food", packSize: 400, servingSize: null, categoryId: "milk-powder" });
    expect(c.choices.map((x) => x.amount)).toEqual([25, 50, 75]);
    expect(c.note).toBe("No serving size on the label, so a portion is a typical 25 g.");
  });
  it("counts portions for foods used a little at a time", () => {
    const c = portionChoices({ kind: "food", packSize: 400, servingSize: null, categoryId: "seasoning-cubes" });
    expect(c.choices.map((x) => x.amount)).toEqual([4, 8, 12]);
    expect(c.note).toContain("one cube");
  });
});

describe("for you, today", () => {
  const targets = dailyTargets(ME);
  const eaten = { salt_g: 1.1, saturates_g: 5, energy_kcal: 760 };
  const [half, one, two] = pack().choices as [ReturnType<typeof pack>["choices"][number], ReturnType<typeof pack>["choices"][number], ReturnType<typeof pack>["choices"][number]];

  it("half a pack is a good portion and says what is left", () => {
    const r = dayFit(NOODLES, half, targets, eaten)!;
    expect(r.verdict).toBe("good");
    expect(r.headline).toBe("A good portion for today");
    expect(r.because).toBe(
      "Your salt limit is 3.75 g a day, lowered for high blood pressure. You have logged 1.1 g so far. Half a pack adds 1.2 g and leaves you 1.45 g for the rest of today.",
    );
  });
  it("one pack uses up the day's salt", () => {
    const r = dayFit(NOODLES, one, targets, eaten)!;
    expect(r.verdict).toBe("tight");
    expect(r.headline).toBe("Fine once today, but it uses up your salt");
    expect(r.because).toContain("One pack adds 2.4 g, which takes you to 3.5 g: almost all of today.");
    const salt = r.bars.find((b) => b.nutrient === "salt_g")!;
    expect(salt.value).toBe("3.5 of 3.75 g");
    expect(salt.note).toBe("0.25 g left for the rest of today");
    expect(r.bars[0]!.nutrient).toBe("salt_g");
  });
  it("one portion that is half a day's limit by itself is never just a good portion", () => {
    const r = dayFit(NOODLES, one, targets, {})!;
    expect(r.verdict).toBe("tight");
    expect(r.headline).toBe("Fine today, but it takes half of your salt");
    expect(r.because).toBe("Your salt limit is 3.75 g a day, lowered for high blood pressure. Nothing is logged yet today. One pack adds 2.4 g: more than half of today.");
  });
  it("two packs go over, by how much", () => {
    const r = dayFit(NOODLES, two, targets, eaten)!;
    expect(r.verdict).toBe("over");
    expect(r.headline).toBe("Too much salt for you today");
    expect(r.because).toContain("Two packs add 4.8 g, which takes you to 5.9 g: 2.15 g over your limit.");
    const salt = r.bars.find((b) => b.nutrient === "salt_g")!;
    expect(salt.over).toBe(true);
    expect(salt.eatenPct + salt.addPct).toBeLessThanOrEqual(100);
  });
  it("uses the personal calorie limit in the bars", () => {
    const kcal = dayFit(NOODLES, one, targets, eaten)!.bars.find((b) => b.nutrient === "energy_kcal")!;
    expect(kcal.value).toBe("1,080 of 1,800 kcal");
  });
  it("doesn't blame a product for a limit that was already passed without it", () => {
    const water: Nutrients = { energy_kcal: 0, fat_g: 0, saturates_g: 0, sugars_g: 0, salt_g: 0.01 };
    const r = dayFit(water, one, targets, { salt_g: 6 })!;
    expect(r.verdict).toBe("good");
    expect(r.driver).toBeNull();
  });
  it("names someone else instead of saying you", () => {
    const tobi = dailyTargets({ conditions: [], sensitivities: [], about: { age: 6 } });
    const r = dayFit(NOODLES, one, tobi, {}, { who: "Tobi" })!;
    expect(r.because).toContain("Tobi's salt limit is 3 g a day, for a child of 6.");
    expect(r.headline).toBe("Fine once today, but it uses up Tobi's salt");
  });
  it("doesn't call a Poor match a good portion", () => {
    expect(dayFit(NOODLES, half, targets, eaten, { poor: true })!.headline).toBe("Within the limits today, in this amount");
  });
  it("never says fine or good under a caution (AI test 2026-12-24)", () => {
    // "May contain peanuts" for someone with a peanut allergy: the card sat under it saying "Fine today".
    const heads = [half, one, pack().choices[2]!].map((c) => dayFit(NOODLES, c, targets, {}, { caution: true })!.headline);
    for (const h of heads) expect(h).not.toMatch(/fine|good/i);
    expect(dayFit(NOODLES, one, targets, {}, { caution: true })!.headline).toBe("It would also take half of your salt today");
    const water: Nutrients = { energy_kcal: 0, fat_g: 0, saturates_g: 0, sugars_g: 0, salt_g: 0.01 };
    expect(dayFit(water, one, targets, {}, { caution: true })!.headline).toBe("Inside the daily limits, but read the caution first");
  });
  it("offers the label's serving when the pack holds two or more of them (AI test 2026-12-24)", () => {
    // A 150 g box of crackers with a 30 g serving defaulted to the whole box.
    const crackers = portionChoices({ kind: "food", packSize: 150, servingSize: 30, categoryId: "biscuits" });
    expect(crackers.choices.map((c) => c.label)).toEqual(["1 serving", "2 servings", "3 servings"]);
    expect(crackers.choices[crackers.initial]!.amount).toBe(30);
    // A pack that is one serving stays a pack.
    expect(portionChoices({ kind: "food", packSize: 70, servingSize: 70, categoryId: "noodles" }).choices[1]!.label).toBe("1 pack");
  });
  it("has nothing to say without limits or label values", () => {
    expect(dayFit(NOODLES, one, dailyTargets({ conditions: ["infant"], sensitivities: [] }), {})).toBeNull();
    expect(dayFit({ energy_kcal: null, fat_g: null, saturates_g: null, sugars_g: null, salt_g: null }, one, targets, {})).toBeNull();
  });
});
