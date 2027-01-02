import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { totpAt } from "../src/server/crypto";
import { BARCODES, E2E_APPROVER_EMAIL, E2E_EDITOR_EMAIL, E2E_OFF_ADMIN } from "./constants";
import { AMAKA_NEEDS, client, createUser, myScanIds, postForm, postJson, scan } from "./helpers";

/**
 * Phase 3 (catalogue and lookup) and Phase 4 (assessment and decisions).
 * Exit criterion: scan, search and manual entry all reach a product or "not found".
 */

test.describe("lookup, search, results (HTTP)", () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== "desktop", "HTTP flows run once");
  });

  test("typed barcode → stored result with an exact-match note; mistyped and unknown barcodes", async ({ baseURL }) => {
    const u = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    const ok = await scan(u.ctx, baseURL!, { barcode: BARCODES.noodles }, "manual");
    expect(ok.status).toBe(200);
    expect(ok.body.url).toMatch(/^\/scans\/[0-9a-f-]{36}$/);
    const html = await (await u.ctx.get(ok.body.url!)).text();
    expect(html).toContain("Chicken Instant Noodles");
    expect(html).toContain("Exact barcode match.");
    expect(html).toContain("Not suitable");

    // One digit wrong: refused before any lookup (check digit).
    const typo = await scan(u.ctx, baseURL!, { barcode: "2000000000016" }, "manual");
    expect(typo).toEqual({ status: 422, body: { error: "invalid_barcode" } });
    expect((await postForm(u.ctx, baseURL!, "/api/scans", { barcode: "2000000000016", method: "manual" })).headers()["location"]).toBe("/scan?e=check_digit");

    // Valid but unknown: "not found", and no scan is stored.
    const before = (await myScanIds(u.ctx)).length;
    expect((await scan(u.ctx, baseURL!, { barcode: BARCODES.unknown }, "manual")).status).toBe(404);
    expect((await postForm(u.ctx, baseURL!, "/api/scans", { barcode: BARCODES.unknown, method: "manual" })).headers()["location"]).toBe(
      `/scan?missing=${BARCODES.unknown}`,
    );
    expect((await u.ctx.get(`/scan?missing=${BARCODES.unknown}`)).ok()).toBe(true);
    expect(await (await u.ctx.get(`/scan?missing=${BARCODES.unknown}`)).text()).toContain("We don&#x27;t have this product yet");
    expect((await myScanIds(u.ctx)).length).toBe(before);
  });

  test("guests: barcode → public page; unknown → not found (no account needed)", async ({ baseURL }) => {
    const anon = await client(baseURL!);
    const r = await anon.get(`/browse/scan?barcode=${BARCODES.malt}`, { maxRedirects: 0 });
    expect(r.status()).toBe(307);
    expect(r.headers()["location"]).toBe("/p/malt");
    const nf = await (await anon.get(`/browse/scan?barcode=${BARCODES.unknown}`)).text();
    expect(nf).toContain("We don&#x27;t have this product yet");
    expect(await (await anon.get("/browse/scan?barcode=12345")).text()).toContain("Barcodes on food packs have 8, 12 or 13 digits");
    // The no-JavaScript form post from a guest goes to the public page too.
    expect((await postForm(anon, baseURL!, "/api/scans", { barcode: BARCODES.malt, method: "manual" })).headers()["location"]).toBe("/p/malt");
  });

  test("Open Food Facts: imported as unverified, normalised, attributed, never an alternative (D4/D5/H13)", async ({ baseURL }) => {
    // Owner's decision (2027-01-02): NutriLens no longer pulls data from any source on a scan or a search.
    test.skip(true, "the catalogue no longer imports from Open Food Facts");
    const anon = await client(baseURL!);
    const r = await anon.get(`/browse/scan?barcode=${BARCODES.offFixture}`, { maxRedirects: 0 });
    expect(r.headers()["location"]).toBe(`/p/off-${BARCODES.offFixture}`);
    const page = await (await anon.get(`/p/off-${BARCODES.offFixture}`)).text();
    expect(page).toContain("Shrimp Flavour Noodles");
    expect(page).toContain("Open Food Facts");
    expect(page).toContain("Open Database Licence");
    expect(page).toContain("450 kcal"); // from 1883 kJ
    expect(page).toContain("2.75 g"); // salt from 1.1 g sodium
    expect(page).toContain("Calories converted from kJ.");
    expect(page).toContain('name="robots" content="noindex"');

    // Personal check: shrimp hidden inside brackets is found (H4); traces of milk noted.
    const u = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    const s = await scan(u.ctx, baseURL!, { barcode: BARCODES.offFixture }, "scan");
    const html = await (await u.ctx.get(s.body.url!)).text();
    expect(html).toContain("Not suitable");
    expect(html).toContain("NutriLens hasn&#x27;t checked this data yet");

    // It never appears as someone else's better option, even though it's in the same category.
    const res = await (await u.ctx.get("/result/noodles")).text();
    expect(res).not.toContain("Shrimp Flavour Noodles");
  });

  test("search reaches Open Food Facts worldwide when we don't have the product (non-Nigerian on request)", async ({ baseURL }) => {
    // Owner's decision (2027-01-02): NutriLens no longer pulls data from any source on a scan or a search.
    test.skip(true, "the catalogue no longer imports from Open Food Facts");
    const anon = await client(baseURL!);
    // Fix plan P1-01/P1-02: products not sold in Nigeria only when asked for, never "Country not listed".
    const nigerian = await (await anon.get("/browse?q=hazelnut%20cocoa")).text();
    expect(nigerian).not.toContain("Hazelnut Cocoa Spread");
    expect(nigerian).not.toContain("Country not listed");
    const html = await (await anon.get("/browse?q=hazelnut%20cocoa&foreign=1")).text();
    expect(html).toContain("Also found in Open Food Facts");
    expect(html).toContain("Hazelnut Cocoa Spread");
    expect(html).toContain("Not sold in Nigeria · sold in United Kingdom, France");
    expect(html).toContain(`href="/browse/scan?barcode=${BARCODES.offAbroad}"`);
    expect(html).toContain("Open Database Licence");
    // In-store codes (prefix 2) are never offered: they don't identify a product.
    expect(await (await anon.get("/browse?q=shrimp%20flavour")).text()).not.toContain("Also found in Open Food Facts");
    // A category filter searches our catalogue only.
    expect(await (await anon.get("/browse?q=hazelnut%20cocoa&category=spreads&foreign=1")).text()).not.toContain("Also found in Open Food Facts");

    // Opening a candidate imports the full record (unverified), then it's in our own results.
    const r = await anon.get(`/browse/scan?barcode=${BARCODES.offAbroad}`, { maxRedirects: 0 });
    expect(r.headers()["location"]).toBe(`/p/off-${BARCODES.offAbroad}`);
    const again = await (await anon.get("/browse?q=hazelnut%20cocoa&foreign=1")).text();
    expect(again).toContain("Hazelnut Cocoa Spread");
    expect(again).toContain("Not sold in Nigeria");
    expect(again).not.toContain("Also found in Open Food Facts");

    // Signed in: picking a candidate creates a stored result.
    const u = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    const pick = await postForm(u.ctx, baseURL!, "/api/scans", { barcode: BARCODES.offAbroad, method: "search" });
    expect(pick.status()).toBe(303);
    expect(pick.headers()["location"]).toMatch(/^\/scans\//);
    expect(await (await u.ctx.get("/search?q=cocoa%20spread&foreign=1")).text()).toContain("Hazelnut Cocoa Spread");
  });

  test("search: typo-tolerant, category filter, empty state; a pick creates a scan, viewing doesn't", async ({ baseURL }) => {
    const anon = await client(baseURL!);
    const fuzzy = await (await anon.get("/browse?q=chiken%20noodels")).text();
    expect(fuzzy).toContain("Chicken Instant Noodles");
    expect(fuzzy).toContain("no exact match");
    const byBrand = await (await anon.get("/browse?q=demo%20drinks&category=malt-drinks")).text();
    expect(byBrand).toContain("Classic Malt Drink");
    expect(byBrand).not.toContain("Chicken Instant Noodles");
    expect(await (await anon.get("/browse?q=zzqqxxvv")).text()).toContain("No products match");
    expect(await (await anon.get(`/browse?q=${BARCODES.noodlesC}`)).text()).toContain("Wholewheat Veg Noodles");

    const u = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    await u.ctx.get("/result/noodles");
    await u.ctx.get("/result/malt");
    expect(await myScanIds(u.ctx)).toEqual([]);
    const pick = await postForm(u.ctx, baseURL!, "/api/scans", { productId: "noodlesC", method: "search" });
    expect(pick.status()).toBe(303);
    expect(pick.headers()["location"]).toMatch(/^\/scans\//);
    expect(await myScanIds(u.ctx)).toHaveLength(1);
  });

  test("a stored result opens as it was; changes are flagged; re-check makes a new one (F15/H16)", async ({ baseURL }) => {
    const u = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    const first = await scan(u.ctx, baseURL!, { productId: "noodles" });
    // Drop the seafood allergies.
    expect((await postJson(u.ctx, baseURL!, "/api/me/needs", { conditions: ["hypertension"], sensitivities: [], customAvoid: [] })).status()).toBe(200);
    const old = await (await u.ctx.get(first.body.url!)).text();
    expect(old).toContain("Not suitable");
    expect(old).toContain("your health needs changed");
    expect(old).toContain("Re-check with today&#x27;s data");

    const re = await postForm(u.ctx, baseURL!, "/api/scans", { productId: "noodles", method: "recheck" });
    const fresh = await (await u.ctx.get(re.headers()["location"]!)).text();
    expect(fresh).not.toContain("Not suitable");
    expect(fresh).not.toContain("your health needs changed");
    expect(await myScanIds(u.ctx)).toHaveLength(2);
  });

  test("alternatives: verified, same category, pass 'may contain', ranked by score, with reasons (F10)", async ({ baseURL }) => {
    const u = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    // React separates text pieces with <!-- --> markers in server HTML.
    const html = (await (await u.ctx.get("/result/noodles")).text()).replace(/<!-- -->/g, "");
    // Unverified noodles in the seeded snapshot only beat this one by being less bad (Poor
    // matches), so they aren't offered: just the one verified option.
    // The noodles are Not suitable for this profile (crayfish), so the options are named for
    // passing the checks rather than "healthier" (audit H3).
    expect(html).toContain("Options that pass your checks (1)");
    expect(html).not.toContain("Not yet verified");
    // What to look for, and tips for each declared need.
    expect(html).toContain("Salt: look for 0.3 g or less per 100 g (this one has 2.8 g).");
    expect(html).toContain("Shopping tips for your needs");
    expect(html).toContain("Wholewheat Veg Noodles");
    // noodlesB says "May contain crustaceans" → excluded for a seafood allergy.
    expect(html).not.toContain("Low-Salt Chicken Noodles");
    expect(html).toMatch(/\d+% less salt per 100 g/);
    expect(html).toContain("never by commission");
    // The unverified Zero Sugar Malt is never offered.
    const malt = await (await u.ctx.get("/result/malt")).text();
    expect(malt).not.toContain("Zero Sugar Malt");
  });

  test("compare: the person picks both; lower values bold; no winner; single-option state (F12/B4)", async ({ baseURL }) => {
    const anon = await client(baseURL!);
    const pick = await (await anon.get("/compare?a=noodles")).text();
    expect(pick).toContain("Pick a product to compare with");
    expect(pick).toContain("Low-Salt Chicken Noodles");
    expect(pick).toContain("Wholewheat Veg Noodles");
    expect(pick).not.toContain("Classic Malt Drink");
    const table = await (await anon.get("/compare?a=noodles&b=noodlesC")).text();
    expect(table).toContain("Lower values are in bold");
    expect(table).toContain("no overall winner");
    expect(table).toContain("(lower)");
    const mixed = await (await anon.get("/compare?a=noodles&b=malt")).text();
    expect(mixed).toContain("per 100 g and per 100 ml");
    expect(await (await anon.get("/compare?a=noodles&q=zzqqxx")).text()).toContain("No products match");
  });

  test("H18: Not suitable and Caution results always say to check the pack", async ({ baseURL }) => {
    const u = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    const html = await (await u.ctx.get("/result/noodlesB")).text();
    expect(html).toContain("Caution");
    expect(html).toContain("Always check the physical pack too");
    expect((await (await client(baseURL!)).get("/help/allergies")).ok()).toBe(true);
  });
});

// ---------------------------------------------------------------- browser

async function signInBrowser(page: Page, ctx: APIRequestContext) {
  const state = await ctx.storageState();
  await page.context().addCookies(state.cookies);
}

async function passMfa(page: Page) {
  await page.goto("/mfa");
  const html = await page.content();
  const secret = /secret=([A-Z2-7]+)/.exec(html)![1]!;
  await page.getByLabel(/code/i).fill(totpAt(secret, Math.floor(Date.now() / 30000)));
  await page.getByRole("button", { name: /verify|continue|confirm/i }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

/** An EAN-13 barcode as SVG (to photograph with a screenshot). */
function ean13Svg(code: string): string {
  const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
  const R = L.map((p) => [...p].map((b) => (b === "0" ? "1" : "0")).join(""));
  const G = R.map((p) => [...p].reverse().join(""));
  const PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];
  const d = [...code].map(Number);
  let bits = "101";
  for (let i = 1; i <= 6; i++) bits += (PARITY[d[0]!]![i - 1] === "L" ? L : G)[d[i]!]!;
  bits += "01010";
  for (let i = 7; i <= 12; i++) bits += R[d[i]!]!;
  bits += "101";
  const m = 4;
  const quiet = 12 * m;
  const rects = [...bits].map((b, i) => (b === "1" ? `<rect x="${quiet + i * m}" y="20" width="${m}" height="160"/>` : "")).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${bits.length * m + 2 * quiet}" height="200"><rect width="100%" height="100%" fill="#fff"/><g fill="#000">${rects}</g></svg>`;
}

test.describe("browser", () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== "desktop", "runs once");
  });

  test("scanner: typed barcode and a photo of a barcode (WebAssembly decoder) both reach a result, CSP-clean", async ({ page, baseURL, browser }) => {
    const violations: string[] = [];
    page.on("console", (m) => /Content Security Policy|Refused to/i.test(m.text()) && violations.push(m.text()));
    const u = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    await signInBrowser(page, u.ctx);

    await page.goto("/scan");
    await page.getByLabel("Or type the barcode or the product name").fill("2000000000016");
    await page.getByRole("button", { name: "Look it up" }).click();
    await expect(page.getByText(/one digit is probably mistyped/)).toBeVisible();
    await page.getByLabel("Or type the barcode or the product name").fill(BARCODES.malt);
    await page.getByRole("button", { name: "Look it up" }).click();
    await expect(page).toHaveURL(/\/scans\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Classic Malt Drink");

    // Photograph a barcode: render it, screenshot it, upload it.
    const art = await browser.newPage();
    await art.setContent(ean13Svg(BARCODES.noodlesC));
    const png = await art.locator("svg").screenshot();
    await art.close();
    await page.goto("/scan");
    // The scan page also has the label-photo inputs: pick the barcode one by its name.
    await page.getByLabel(/Upload a photo of the (barcode|pack)/).setInputFiles({ name: "barcode.png", mimeType: "image/png", buffer: png });
    await expect(page).toHaveURL(/\/scans\/[0-9a-f-]{36}$/, { timeout: 20_000 });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Wholewheat Veg Noodles");
    await expect(page.getByText("Exact barcode match.")).toBeVisible();
    expect(violations, violations.join("\n")).toEqual([]);
  });

  test("W4: in-app browsers get an 'open in your browser' prompt", async ({ browser, baseURL }) => {
    const ctx = await browser.newContext({
      baseURL,
      userAgent: "Mozilla/5.0 (Linux; Android 13; SM-A135F; wv) AppleWebKit/537.36 Version/4.0 Chrome/120 Mobile Safari/537.36 Instagram 300.0",
    });
    const page = await ctx.newPage();
    await page.goto("/browse/scan");
    await expect(page.getByText("You're in Instagram's built-in browser")).toBeVisible();
    await expect(page.getByRole("link", { name: "Open NutriLens in Chrome" })).toHaveAttribute("href", /^intent:\/\//);
    await ctx.close();
  });

  test("catalogue editor: new product needs a second reviewer; self-approval refused; a name fix goes live directly (A2/A3)", async ({ browser, baseURL }) => {
    const editor = await createUser(baseURL!, { email: E2E_EDITOR_EMAIL });
    const approver = await createUser(baseURL!, { email: E2E_APPROVER_EMAIL });
    const ep = await (await browser.newContext({ baseURL })).newPage();
    await signInBrowser(ep, editor.ctx);
    await passMfa(ep);

    await ep.goto("/admin/products/new");
    await ep.getByLabel("Barcode").fill("2000000000091");
    await ep.getByLabel("Name").fill("Plantain Chips");
    await ep.getByLabel("Brand").fill("E2E Snacks");
    await ep.getByLabel("Category").selectOption("snacks");
    await ep.getByLabel("Food or drink").selectOption("food");
    await ep.getByLabel("Pack size (g or ml)").fill("50");
    await ep.getByLabel("Ingredients, as printed").fill("Plantain, vegetable oil (palm olein), salt");
    await ep.getByLabel("Energy (kJ)").fill("2180");
    await ep.getByLabel("Fat (g)", { exact: true }).fill("30");
    await ep.getByLabel("Saturated fat (g)").fill("14");
    await ep.getByLabel("Sugars (g)").fill("2");
    await ep.getByLabel("Sodium (g)").fill("0.2");
    await ep.getByLabel("Carbohydrate (g)").fill("62");
    await ep.getByLabel("Protein (g)").fill("2");
    await ep.getByLabel(/Mark as verified/).check();
    await ep.getByRole("button", { name: "Create product" }).click();
    await expect(ep.getByText("It goes live once another reviewer approves it.")).toBeVisible();
    await expect(ep.getByText("You made this change, so another reviewer has to approve it")).toBeVisible();
    const productUrl = ep.url().replace(/\?.*$/, "");
    const productId = productUrl.split("/").pop()!;

    // Not public yet.
    const anon = await client(baseURL!);
    expect((await anon.get(`/p/${productId}`)).status()).toBe(404);

    // The second reviewer approves.
    const ap = await (await browser.newContext({ baseURL })).newPage();
    await signInBrowser(ap, approver.ctx);
    await passMfa(ap);
    await ap.goto(productUrl);
    await expect(ap.getByText("Why it needs a second reviewer: New product")).toBeVisible();
    await ap.getByRole("button", { name: "Approve and publish" }).click();
    await expect(ap.getByText("Approved and published.")).toBeVisible();

    const pub = await (await anon.get(`/p/${productId}`)).text();
    expect(pub).toContain("Plantain Chips");
    expect(pub).toContain("compared this record with the physical pack");
    expect(pub).toContain("0.5 g"); // salt from 0.2 g sodium

    // A name-only fix goes live without a second reviewer.
    await ep.goto(productUrl);
    await ep.getByLabel("Name").fill("Plantain Chips, Salted");
    await ep.getByRole("button", { name: "Save new version" }).click();
    await expect(ep.getByText("Saved and published.")).toBeVisible();
    expect(await (await anon.get(`/p/${productId}`)).text()).toContain("Plantain Chips, Salted");

    // An ingredient change waits for approval; the live page keeps the old data meanwhile.
    await ep.getByLabel("Ingredients, as printed").fill("Plantain, vegetable oil, salt, groundnut oil");
    await ep.getByRole("button", { name: "Save new version" }).click();
    await expect(ep.getByText("Why it needs a second reviewer: Ingredients changed")).toBeVisible();
    expect(await (await anon.get(`/p/${productId}`)).text()).not.toContain("groundnut");

    // Search finds it once live.
    expect(await (await anon.get("/browse?q=plantian")).text()).toContain("Plantain Chips, Salted");
  });

  test("/admin/off: search Open Food Facts and import, import by barcode, seed snapshots", async ({ browser, baseURL }) => {
    const admin = await createUser(baseURL!, { email: E2E_OFF_ADMIN });
    const p = await (await browser.newContext({ baseURL })).newPage();
    await signInBrowser(p, admin.ctx);
    await passMfa(p);

    await p.goto("/admin/off?q=hazelnut");
    await expect(p.getByText("Hazelnut Cocoa Spread")).toBeVisible();
    await expect(p.getByText("United Kingdom, France")).toBeVisible();
    await p.getByRole("button", { name: "Import" }).first().click();
    // Another test may have imported it already: either way it's now in the catalogue.
    await expect(p.getByText(/1 added as unverified|1 already in the catalogue/)).toBeVisible();
    const anon = await client(baseURL!);
    expect(await (await anon.get(`/p/off-${BARCODES.offAbroad}`)).text()).toContain("Hazelnut Cocoa Spread");

    const box = p.getByLabel(/Barcodes, up to 50/);
    await box.fill(`${BARCODES.offAbroad}, ${BARCODES.unknown}\n123`);
    await box.locator("xpath=ancestor::form").getByRole("button", { name: "Import" }).click();
    const byBarcode = p.getByRole("region", { name: "Import by barcode" });
    await expect(byBarcode.getByText("0 added as unverified, 1 already in the catalogue.")).toBeVisible();
    await expect(p.getByText(`${BARCODES.unknown}: Open Food Facts doesn't have it`)).toBeVisible();
    await expect(p.getByText("123: not a valid barcode")).toBeVisible();

    // Snapshot seeding is offered to admins. (Not clicked here: e2e keeps a small catalogue, and
    // seeding ~600 products would change what other tests see. Seeding is unit-tested.)
    await expect(p.getByText(/Nigeria \(tagged Nigeria/)).toBeVisible();
    await expect(p.getByRole("button", { name: /^Seed \d+ missing product/ })).toBeVisible();
  });
});
