import { describe, expect, it } from "vitest";
import { guestPageFor } from "./route-policy";
import { safeNext } from "./validate";

/** Live site check of 10 Dec 2026: the app side. Pure functions only. */

describe("'Checked against pack' needs a confirmed unit and proof of the Nigerian product", () => {
  const ok = { source: "off", barcode: "5449000664686", nafdac: null, originConfirmed: false, unitGuessed: false };
  it("an Open Food Facts record with a foreign barcode and nothing else is refused", async () => {
    const { packCheckProblems } = await import("./catalogue-admin");
    expect(packCheckProblems(ok)).toHaveLength(1);
    expect(packCheckProblems(ok)[0]).toMatch(/no proof it is the product sold in Nigeria/);
  });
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
