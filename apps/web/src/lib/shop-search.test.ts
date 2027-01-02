import { describe, expect, it } from "vitest";
import { shopSearchLinks, shopSearchWords } from "./shop-search";

describe("find it online", () => {
  it("searches for the brand and the name, the brand only once", () => {
    expect(shopSearchWords("Golden Penny", "Semovita")).toBe("Golden Penny Semovita");
    expect(shopSearchWords("Milo", "MILO Activ-Go 400 g")).toBe("MILO Activ-Go 400 g");
    expect(shopSearchWords(null, "  Peak   Milk ")).toBe("Peak Milk");
  });

  it("links only to the shops' own search pages, with the words encoded", () => {
    const links = shopSearchLinks("Dangote", "Sugar & <b>spice</b>?x=1#y");
    expect(links.map((l) => l.shop)).toEqual(["Jumia", "Konga"]);
    for (const l of links) {
      const u = new URL(l.href);
      expect(["www.jumia.com.ng", "www.konga.com"]).toContain(u.hostname);
      expect(u.protocol).toBe("https:");
      expect(u.hash).toBe("");
      expect([...u.searchParams.values()]).toEqual(["Dangote Sugar & <b>spice</b>?x=1#y"]);
    }
  });

  it("offers nothing for a product with no usable name", () => {
    expect(shopSearchLinks("", " ")).toEqual([]);
  });
});
