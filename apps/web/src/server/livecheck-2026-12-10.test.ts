import { describe, expect, it } from "vitest";
import { guestPageFor } from "./route-policy";
import { safeNext, withNext } from "./validate";
import { matchConfidence } from "@/lib/catalogue-types";
import { cleanIngredientText } from "@/lib/catalogue-quality";

/** Live site check of 10 Dec 2026: the app side. Pure functions only. */

describe("'Checked against pack' needs a confirmed unit and proof of the Nigerian product", () => {
  const ok = { source: "off", barcode: "5449000664686", nafdac: null, originConfirmed: false, unitGuessed: false };
  it("an Open Food Facts record with a foreign barcode and nothing else is refused", async () => {
    const { packCheckProblems } = await import("./catalogue-admin");
    expect(packCheckProblems(ok)).toHaveLength(1);
    expect(packCheckProblems(ok)[0]).toMatch(/no proof it is the product sold in Nigeria/);
    // The first import of the admin module is slow on a cold run.
  }, 30_000);
  it("a 615 barcode, a NAFDAC number or the reviewer's confirmation is proof", async () => {
    const { packCheckProblems } = await import("./catalogue-admin");
    expect(packCheckProblems({ ...ok, barcode: "6151100038517" })).toEqual([]);
    expect(packCheckProblems({ ...ok, nafdac: "A1-8256" })).toEqual([]);
    expect(packCheckProblems({ ...ok, originConfirmed: true })).toEqual([]);
  });
  it("a drink with values per 100 g is refused whatever its source", async () => {
    const { packCheckProblems } = await import("./catalogue-admin");
    expect(packCheckProblems({ ...ok, source: "nutrilens", unitGuessed: true })).toHaveLength(1);
    expect(packCheckProblems({ ...ok, unitGuessed: true })).toHaveLength(2);
  });
  it("NutriLens's own and Foodinfo records need no extra proof of origin", async () => {
    const { packCheckProblems } = await import("./catalogue-admin");
    expect(packCheckProblems({ ...ok, source: "nutrilens" })).toEqual([]);
    expect(packCheckProblems({ ...ok, source: "foodinfo" })).toEqual([]);
  });
});

describe("a guest who opens Scan or Search gets the guest page, not sign-in", () => {
  it("keeps what was asked for", () => {
    expect(guestPageFor("/scan")).toBe("/browse/scan?guest=1");
    expect(guestPageFor("/scan?barcode=6154000230470")).toBe("/browse/scan?barcode=6154000230470&guest=1");
    expect(guestPageFor("/search?q=indomie&category=instant-noodles&x=1")).toBe("/browse?q=indomie&category=instant-noodles&guest=1");
  });
  it("every other private page still goes to sign-in", () => {
    for (const p of ["/home", "/admin", "/scan/label", "/search/x", "/history", null, "", "https://evil.example/scan"]) expect(guestPageFor(p)).toBeNull();
  });
  it("is always one of our own paths", () => {
    for (const p of ["/scan?barcode=//evil.example", "/search?q=%0d%0ahttps://evil.example"]) {
      const to = guestPageFor(p)!;
      expect(safeNext(to, "")).toBe(to);
    }
  });
});

describe("re-audit of 10 Dec 2026", () => {
  it("the Product match card agrees with the footer on a pack-checked record", () => {
    expect(matchConfidence("scan", "off").text).toMatch(/hasn't checked this data yet/);
    const checked = matchConfidence("scan", "off", true);
    expect(checked.text).not.toMatch(/hasn't checked/);
    expect(checked.text).toMatch(/checked it against the pack/);
    expect(matchConfidence("search", "foodinfo", true).text).not.toMatch(/hasn't checked/);
  });
  it("a barcode read in with the ingredients is dropped; amounts and E-numbers stay", () => {
    expect(cleanIngredientText("Peanuts, Honey, Sugar, Salt 6 154000 127152")).toBe("Peanuts, Honey, Sugar, Salt");
    expect(cleanIngredientText("Peanuts, Salt. 6154000127152")).toBe("Peanuts, Salt");
    expect(cleanIngredientText("Molasses, Salt 6 154000 127152. Allergy advice: peanuts")).toBe("Molasses, Salt. Allergy advice: peanuts");
    expect(cleanIngredientText("Sugar (11%), Colour (E150d), Vitamin B12")).toBe("Sugar (11%), Colour (E150d), Vitamin B12");
    expect(cleanIngredientText("Wheat flour, Salt 1.5%")).toBe("Wheat flour, Salt 1.5%");
  });
  it("signed out, /home goes to sign-in with its return path like any other page", () => {
    expect(withNext("/sign-in", "/home", {}, "")).toBe("/sign-in?next=%2Fhome");
    expect(withNext("/sign-in", null, {}, "")).toBe("/sign-in");
  });
});
