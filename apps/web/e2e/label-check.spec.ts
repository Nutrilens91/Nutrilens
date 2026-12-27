import { expect, test } from "@playwright/test";
import sharp from "sharp";
import { client, createUser, uploadTicket } from "./helpers";

/**
 * Check from a label photo (/scan/label) and Explain this result, end to end. The label reader
 * is on fixtures (OCR_PROVIDER=fixture: a coconut biscuit, "may contain milk", and sugars
 * misread as 260 g with low confidence) and so is the explainer (RESULT_EXPLAINER=fixture).
 */

async function photo(label: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="700"><rect width="100%" height="100%" fill="#fff"/><text x="40" y="120" font-size="64">${label}</text></svg>`;
  return sharp(Buffer.from(svg)).jpeg().toBuffer();
}

const MILK = { conditions: [], sensitivities: ["milk"], customAvoid: [] };

test.describe("check from a label photo", () => {
  test("photos → what was read → unsure values checked first → the rules' verdict, nothing stored", async ({ baseURL }) => {
    const u = await createUser(baseURL!, { needs: MILK });
    const form: Record<string, string> = {
      photo_ingredients: await uploadTicket(u.ctx, baseURL!, await photo("INGREDIENTS")),
      photo_nutrition: await uploadTicket(u.ctx, baseURL!, await photo("NUTRITION")),
    };
    const res = await u.ctx.post("/api/label-check", { form, headers: { origin: baseURL!, accept: "application/json" } });
    expect(res.status(), await res.text()).toBe(200);
    const { url } = (await res.json()) as { url: string };
    expect(url).toMatch(/^\/scan\/label\/check\?/);
    const q = new URL(url, baseURL).searchParams;
    expect(q.get("name")).toBe("Coconut Biscuits");
    expect(q.get("low")).toBe("sugars");

    // The AI wasn't sure of the sugar: no verdict until the person has looked at it.
    const held = await (await u.ctx.get(url)).text();
    expect(held).toContain("Check these values first");
    expect(held).toContain("Sugars (g) (check this)");
    expect(held).not.toContain('id="verdict"');

    // Corrected and sent again (the form drops `low`): the rules' verdict, marked as read by AI.
    q.set("sugars", "26");
    q.delete("low");
    const page = await (await u.ctx.get(`/scan/label/check?${q}`)).text();
    expect(page).toContain('id="verdict"');
    // "May contain milk" against a declared milk allergy: a trace, not a pass.
    expect(page).toMatch(/id="verdict"[^>]*>Caution</);
    expect(page).toMatch(/May contain milk/);
    expect(page).toContain("Add this product");

    // Nothing was stored: no scan in the person's history.
    const data = (await (await u.ctx.get("/api/me/export")).json()) as { scans: unknown[] };
    expect(data.scans).toEqual([]);
    // The tickets were single-use: the photos are gone.
    const again = await u.ctx.post("/api/label-check", { form, headers: { origin: baseURL!, accept: "application/json" } });
    expect(((await again.json()) as { code?: string }).code).toBe("upload");
  });

  test("some photo is required, and signed-out people are sent to sign in", async ({ baseURL }) => {
    const u = await createUser(baseURL!, { needs: MILK });
    const res = await u.ctx.post("/api/label-check", { form: { barcode: "" }, headers: { origin: baseURL!, accept: "application/json" } });
    expect(((await res.json()) as { code?: string }).code).toBe("photos_missing");
    // The front of the pack on its own is enough to start from.
    const front = await u.ctx.post("/api/label-check", {
      form: { photo_front: await uploadTicket(u.ctx, baseURL!, await photo("FRONT")) },
      headers: { origin: baseURL!, accept: "application/json" },
    });
    expect(((await front.json()) as { url?: string }).url).toBeTruthy();
    const guest = await client(baseURL!);
    const r = await guest.post("/api/label-check", { form: {}, headers: { origin: baseURL! }, maxRedirects: 0 });
    expect(r.status()).not.toBe(200);
    expect(r.headers()["location"] ?? "").toMatch(/sign-in|^$/);
  });

  test("the scan page and a barcode miss offer the label check", async ({ baseURL }) => {
    const u = await createUser(baseURL!, { needs: MILK });
    // One screen for the barcode and the label (2026-12-23): the label photos are taken on the
    // scan page itself, and a barcode miss leads with them, the barcode carried along.
    const scan = await (await u.ctx.get("/scan")).text();
    expect(scan).toContain("No barcode? Use the label");
    expect(scan).toContain("Read the label");
    const miss = await (await u.ctx.get("/scan?missing=6151234567892")).text();
    expect(miss).toContain("The label is enough");
    expect(miss).toMatch(/name="barcode"[^>]*value="6151234567892"/);
    expect(miss).toContain("check it now from a photo of the label");
  });
});

test.describe("a rating by name", () => {
  test("a product NutriLens doesn't have gets an estimate, never a pass for an allergy", async ({ baseURL }) => {
    const u = await createUser(baseURL!, { needs: { conditions: [], sensitivities: ["peanut"], customAvoid: [] } });
    const crackers = await (await u.ctx.get("/check?name=Zuma%20crackers")).text();
    expect(crackers).toContain('data-estimate="Check the pack first"');
    expect(crackers).not.toMatch(/data-estimate="Good/);
    expect(crackers).toContain("Example shop listing");
    expect(crackers).not.toContain("invented.example");
    expect(await (await u.ctx.get("/check?name=Zuma%20groundnut%20bar")).text()).toContain('data-estimate="Likely not suitable"');
    // A barcode nobody knows, and a name typed in the scan box.
    expect(await (await u.ctx.get("/scan?missing=6151234567892")).text()).toContain("What does the pack say it is?");
    const typed = await u.ctx.post("/api/scans", { form: { barcode: "Zuma crackers", method: "manual" }, headers: { origin: baseURL! }, maxRedirects: 0 });
    expect(typed.headers()["location"]).toMatch(/\/search\?q=Zuma/);
    expect(await (await u.ctx.get("/search?q=zzqqxxvv")).text()).toContain("/check?name=zzqqxxvv");
  });
});

test.describe("explain this result", () => {
  test("on request only, under the rules' verdict, never instead of it", async ({ baseURL }) => {
    const u = await createUser(baseURL!, { needs: MILK });
    const plain = await (await u.ctx.get("/scan/label/check?name=Cookies&brand=B&ingredientsText=Wheat%20flour%2C%20milk%20powder&basis=100g")).text();
    expect(plain).toContain("Explain this result");
    expect(plain).not.toContain("NutriLens rated this");

    const explained = await (await u.ctx.get("/scan/label/check?name=Cookies&brand=B&ingredientsText=Wheat%20flour%2C%20milk%20powder&basis=100g&explain=1")).text();
    expect(explained).toMatch(/id="verdict"[^>]*>Not suitable</);
    expect(explained).toContain("NutriLens rated this &quot;Not suitable&quot;");
    // The fixture's invented "999 g" is dropped by the number check.
    expect(explained).not.toContain("999");
    expect(explained).toContain("Written by AI from the facts on this page");
  });
});
