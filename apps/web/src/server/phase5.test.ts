import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { DEFAULT_RULES, labelFlags, validateRulesConfig } from "@nutrilens/rules";
import { parseProductInput } from "@/lib/product-form";
import { parseRulesForm, rulesToFields } from "@/lib/rules-form";
import { cleanPhoto, sniffImage } from "./images";
import { FIXTURE_OCR } from "./ocr";
import { submitterLimit } from "./submissions";

async function jpegWithGps(w = 800, h = 600) {
  return sharp({ create: { width: w, height: h, channels: 3, background: { r: 200, g: 120, b: 40 } } })
    .jpeg()
    .withExif({ IFD0: { Make: "PhoneMaker", Model: "Phone X" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "6/1 27/1 0/1" } })
    .toBuffer();
}

describe("photo safety (S3)", () => {
  it("detects real image types from bytes, not names", async () => {
    expect(sniffImage(await jpegWithGps())).toBe("jpeg");
    expect(sniffImage(Buffer.from("<svg onload=alert(1)>"))).toBeNull();
    expect(sniffImage(Buffer.from("GIF89a...."))).toBeNull();
  });

  it("re-encodes to WebP and strips EXIF, including GPS location and phone model", async () => {
    const input = await jpegWithGps();
    expect((await sharp(input).metadata()).exif).toBeDefined();
    const out = await cleanPhoto(input, 10_000_000);
    if (typeof out === "string") throw new Error(out);
    const meta = await sharp(out.data).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.exif).toBeUndefined();
    expect(out.data.includes(Buffer.from("PhoneMaker"))).toBe(false);
  });

  it("shrinks big photos and refuses tiny, oversized or fake ones", async () => {
    const big = await cleanPhoto(await jpegWithGps(4000, 3000), 50_000_000);
    expect(typeof big !== "string" && Math.max(big.width, big.height)).toBe(2000);
    expect(await cleanPhoto(await jpegWithGps(200, 200), 10_000_000)).toBe("too_small");
    expect(await cleanPhoto(await jpegWithGps(), 100)).toBe("too_large");
    expect(await cleanPhoto(Buffer.from("not an image at all"), 10_000_000)).toBe("not_image");
    // A JPEG header followed by garbage.
    expect(await cleanPhoto(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(2000, 7)]), 10_000_000)).toBe("unreadable");
  });
});

describe("submitter limits (S1)", () => {
  it("new submitters get the standard limit; the record moves it", () => {
    expect(submitterLimit(0, 0, 10)).toBe(10);
    expect(submitterLimit(1, 3, 10)).toBe(10); // fewer than 5 decided
    expect(submitterLimit(1, 9, 10)).toBe(2);
    expect(submitterLimit(9, 1, 10)).toBe(20);
    expect(submitterLimit(6, 4, 10)).toBe(10);
  });
});

describe("text reader output is only a suggestion (D2)", () => {
  it("the fixture's misread sugar value is flagged on the right field", () => {
    const fields = Object.fromEntries(Object.entries(FIXTURE_OCR).map(([k, v]) => [k, v!.value]));
    const p = parseProductInput({ ...fields, kind: "food" }, { allowUncategorised: true });
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    const flags = labelFlags({ kind: "food", basis: p.value.basis, ...p.value.label });
    expect(flags.map((f) => f.field)).toContain("sugars");
    expect(p.value.categoryId).toBe("uncategorised");
  });

  it("reviewers must choose a category; submitters may say 'not sure'", () => {
    const base = { name: "A", brand: "B", kind: "food", basis: "100g" };
    expect(parseProductInput(base).ok).toBe(false);
    expect(parseProductInput(base, { allowUncategorised: true }).ok).toBe(true);
  });
});

describe("rules editor form (A4)", () => {
  it("round-trips the live rules exactly", () => {
    const parsed = parseRulesForm(rulesToFields(DEFAULT_RULES));
    const r = validateRulesConfig({ ...parsed, version: "2026.11.3" }, DEFAULT_RULES);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect({ ...r.rules, version: DEFAULT_RULES.version }).toEqual(JSON.parse(JSON.stringify(DEFAULT_RULES)));
  });

  it("an added word shows up; a blank threshold is refused", () => {
    const f = rulesToFields(DEFAULT_RULES);
    f["lex.sesame.terms"] += "\nsesame paste";
    f["th.food.salt_g.hi"] = "";
    const r = validateRulesConfig({ ...parseRulesForm(f), version: "2026.11.3" }, DEFAULT_RULES);
    expect(r.ok).toBe(false);
    f["th.food.salt_g.hi"] = "1.5";
    const ok = validateRulesConfig({ ...parseRulesForm(f), version: "2026.11.3" }, DEFAULT_RULES);
    expect(ok.ok && ok.rules.lexicons.sesame.terms).toContain("sesame paste");
  });
});
