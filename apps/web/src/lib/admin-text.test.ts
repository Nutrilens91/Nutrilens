import { describe, expect, it } from "vitest";
import { decodeEntities, previewText, productLabel } from "./admin-text";
import { reportStatusText } from "./submission-text";

/** Admin audit 2026-11-28: items 2, 4, 5 and 8. */

describe("decodeEntities (item 2)", () => {
  it("shows imported entities as the characters they stand for", () => {
    expect(decodeEntities("Sodium &lt;0.6 g")).toBe("Sodium <0.6 g");
    expect(decodeEntities("&gt; 5% &amp; &quot;natural&quot; &#39;flavour&#39; &#039;x&#039; &apos;y&apos;")).toBe(`> 5% & "natural" 'flavour' 'x' 'y'`);
  });
  it("decodes once only, and leaves other entities and plain text alone", () => {
    expect(decodeEntities("&amp;lt;0.6")).toBe("&lt;0.6");
    expect(decodeEntities("&nbsp;&#60;&copy;")).toBe("&nbsp;&#60;&copy;");
    expect(decodeEntities("Water, salt")).toBe("Water, salt");
    // Still text: a script tag comes back as text for React to escape, never as markup.
    expect(decodeEntities("&lt;script&gt;")).toBe("<script>");
  });
});

describe("previewText (item 5)", () => {
  it("never cuts mid-word, and says it was cut", () => {
    const note = "The sugar on the pack is much lower than shown here, please check against pack.";
    const p = previewText(note, 70);
    expect(p.endsWith("…")).toBe(true);
    expect(p.length).toBeLessThanOrEqual(70);
    expect(note.startsWith(p.slice(0, -1))).toBe(true);
    // The audit's case: "please check against pack." must not become "please check again".
    expect(previewText("please check against pack.", 20)).toBe("please check…");
    expect(previewText("please check against pack.", 19)).toBe("please check…");
  });
  it("returns short text whole, with spaces tidied", () => {
    expect(previewText("  short   note ", 80)).toBe("short note");
    expect(previewText("exactly ten", 11)).toBe("exactly ten");
  });
  it("cuts a single very long word rather than showing nothing", () => {
    expect(previewText("a".repeat(30), 10)).toBe(`${"a".repeat(9)}…`);
  });
  it("drops trailing punctuation before the ellipsis", () => {
    expect(previewText("Salt, sugar, palm oil and more words", 13)).toBe("Salt, sugar…");
  });
});

describe("productLabel (item 4)", () => {
  it("is Name (Brand), falling back to the id", () => {
    expect(productLabel("off-6154000283001", { name: "Coco Pops", brand: "Kellogg's" })).toBe("Coco Pops (Kellogg's)");
    expect(productLabel("off-6154000283001", { name: "Kellogg's Coco Pops", brand: "Kellogg's" })).toBe("Kellogg's Coco Pops");
    expect(productLabel("off-6154000283001", { name: "Coco Pops", brand: "" })).toBe("Coco Pops");
    expect(productLabel("off-6154000283001", null)).toBe("off-6154000283001");
    expect(productLabel("off-1", { name: "Tom &amp; Jerry", brand: "" })).toBe("Tom & Jerry");
  });
});

describe("reportStatusText (item 8)", () => {
  const now = new Date("2026-11-28T12:00:00Z");
  it("is Waiting for review until a reviewer claims it", () => {
    expect(reportStatusText({ status: "open", claimedBy: null, claimedUntil: null }, now)).toBe("Waiting for review");
    expect(reportStatusText({ status: "open", claimedBy: "r1", claimedUntil: new Date("2026-11-28T12:20:00Z") }, now)).toBe("Being checked");
    // A claim that ran out: back to waiting.
    expect(reportStatusText({ status: "open", claimedBy: "r1", claimedUntil: new Date("2026-11-28T11:00:00Z") }, now)).toBe("Waiting for review");
    expect(reportStatusText({ status: "resolved", claimedBy: null, claimedUntil: null }, now)).toBe("Fixed");
    expect(reportStatusText({ status: "dismissed", claimedBy: null, claimedUntil: null }, now)).toBe("Checked, no change needed");
  });
});
