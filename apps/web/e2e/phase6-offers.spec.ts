import { expect, test } from "@playwright/test";
import { pageFor, passMfa } from "./browser";
import { BARCODES, E2E_PARTNERS_ADMIN } from "./constants";
import { client, createUser, lastMessage, postForm } from "./helpers";

/**
 * Phase 6B: partner offers (F11, A5, C2–C4, D9) and notifications (F18).
 *
 * NOTE: this admin email must be in NUTRILENS_E2E_ADMIN_EMAIL in playwright.config.ts
 * (and ideally moved to constants.ts) for the account to become an admin.
 */

const today = () => new Date().toISOString().slice(0, 10);

test.describe("partner offers and notifications", () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== "desktop", "runs once");
  });

  test("admin adds a partner and imports prices → disclosure → /go follows only the stored URL; a resolved report reaches the inbox", async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const admin = await createUser(baseURL!, { email: E2E_PARTNERS_ADMIN });
    const ap = await pageFor(browser, baseURL!, admin.ctx);
    await passMfa(ap);

    // 1. Add a partner (A5).
    await ap.goto("/admin/partners");
    await ap.locator('input[name="id"]').fill("e2e-shop");
    await ap.locator('input[name="name"]').fill("E2E Shop");
    await ap.locator('input[name="website"]').fill("https://shop.e2e.example");
    await ap.locator('textarea[name="disclosure"]').fill("NutriLens has a paid partnership with E2E Shop.");
    await ap.getByRole("button", { name: "Add partner" }).click();
    await expect(ap.getByText("Partner added.")).toBeVisible();

    // 2. Import prices: one good row, and rows a careless or hostile CSV might contain.
    await ap.goto("/admin/offers/import");
    await ap.getByLabel("Or paste CSV").fill(
      [
        "partner_id,barcode,product_id,price_naira,url,as_of",
        `e2e-shop,${BARCODES.noodles},,"1,250",https://www.shop.e2e.example/noodles?ref=nl,${today()}`,
        `e2e-shop,,noodlesC,900,https://evil.example/steal,${today()}`,
        `e2e-shop,,noodlesC,900,http://shop.e2e.example/c,${today()}`,
        `e2e-shop,,noodlesC,0,https://shop.e2e.example/c,${today()}`,
        `e2e-shop,,noodlesC,900,https://shop.e2e.example/c,2999-01-01`,
      ].join("\n"),
    );
    await ap.getByRole("button", { name: "Import prices" }).click();
    await expect(ap.getByText("1 price(s) imported.")).toBeVisible();
    await expect(ap.getByText(/4 row\(s\) not imported/)).toBeVisible();
    await expect(ap.getByText(/url must be on shop\.e2e\.example/)).toBeVisible();

    // 3. A guest sees the offer on the public page, behind a disclosure (C3, D9).
    const guest = await client(baseURL!);
    const html = await (await guest.get("/p/noodles")).text();
    expect(html).toContain("Where to buy");
    expect(html).toContain("E2E Shop");
    expect(html).toContain("₦1,250");
    expect(html).toContain("Price as of");
    expect(html).not.toContain("https://www.shop.e2e.example/noodles"); // the page never carries the partner URL
    const offerId = /\/go\/([0-9a-f-]{36})/.exec(html)![1]!;
    // A product with no stored offer lists the big online shops instead (2027-01-02): no price, no /go link.
    const noOffer = await (await guest.get("/p/noodlesC")).text();
    expect(noOffer).toContain("Before you go to Jumia");
    expect(noOffer).toContain("https://www.konga.com/search?search=");
    expect(noOffer).not.toContain("E2E Shop");
    expect(noOffer).not.toContain("/go/");

    const gp = await browser.newPage({ baseURL });
    await gp.goto("/p/noodles");
    const cont = gp.getByRole("link", { name: "Continue to E2E Shop" });
    await expect(cont).toBeHidden();
    await gp.getByText("E2E Shop", { exact: true }).click();
    await expect(gp.getByText("NutriLens has a paid partnership with E2E Shop.")).toBeVisible();
    await expect(gp.getByText("NutriLens may earn a commission. This never changes scores or which options we recommend.")).toBeVisible();
    await expect(cont).toBeVisible();
    await expect(cont).toHaveAttribute("href", `/go/${offerId}`);

    // 4. /go follows only the stored URL: nothing in the request can change it (C4).
    const go = await guest.get(`/go/${offerId}?url=https://evil.example&next=//evil.example`, { maxRedirects: 0 });
    expect(go.status()).toBe(302);
    expect(go.headers()["location"]).toBe("https://www.shop.e2e.example/noodles?ref=nl");
    expect(go.headers()["cache-control"]).toContain("no-store");
    expect((await guest.get("/go/not-an-offer", { maxRedirects: 0 })).status()).toBe(404);
    expect((await guest.get("/go/00000000-0000-0000-0000-000000000000", { maxRedirects: 0 })).status()).toBe(404);
    expect((await guest.post(`/go/${offerId}`, { maxRedirects: 0 })).status()).toBe(405);

    // 5. Clicks are counted (no user data); turning the offer off hides it and /go 404s.
    await ap.goto("/admin/offers");
    const row = ap.getByRole("row", { name: /noodles/ });
    await expect(row).toContainText("E2E Shop");
    await expect(row).toContainText("1");
    await row.getByRole("button", { name: "Turn off" }).click();
    await expect(ap.getByText("Offer updated.")).toBeVisible();
    expect((await guest.get(`/go/${offerId}`, { maxRedirects: 0 })).status()).toBe(404);
    const turnedOff = await (await guest.get("/p/noodles")).text();
    expect(turnedOff).not.toContain("E2E Shop");
    expect(turnedOff).not.toContain("/go/");
    expect(turnedOff).toContain("Before you go to Jumia");

    // 6. Every change is audited.
    await ap.goto("/admin/audit");
    const audit = await ap.content();
    for (const action of ["partner.created", "offer.imported", "offer.deactivated"]) expect(audit, action).toContain(action);

    // 7. F18: a reviewer resolves a shopper's report → the reporter's inbox, Home count and email.
    const u = await createUser(baseURL!);
    const note = `Label differs e2e ${Date.now()}`;
    const rep = await u.ctx.post("/api/reports", { form: { productId: "malt", kind: "label_differs", note }, headers: { origin: baseURL! }, maxRedirects: 0 });
    expect(rep.headers()["location"]).toBe("/submissions?m=report_sent");
    expect(await (await u.ctx.get("/home")).text()).toContain("None new");
    await ap.goto("/admin/queue");
    await ap.getByRole("link", { name: new RegExp(note) }).click();
    await ap.getByRole("button", { name: "Claim to review" }).click();
    await ap.getByLabel(/What changed\?/).fill("Updated the label.");
    await ap.getByRole("button", { name: "Mark resolved" }).click();
    await expect(ap.getByText("Report resolved.")).toBeVisible();

    expect(await (await u.ctx.get("/home")).text()).toContain("1 new");
    expect(await (await u.ctx.get("/notifications")).text()).toContain("Thanks: we fixed the problem you reported");
    const mail = await lastMessage(u.email, /reviewer checked your report/);
    expect(mail.body).toContain("/notifications");

    const read = await postForm(u.ctx, baseURL!, "/api/me/notifications/read", { id: "all" });
    expect(read.headers()["location"]).toBe("/notifications");
    expect(await (await u.ctx.get("/home")).text()).toContain("None new");
    // Cross-site posts are refused (W8).
    const xs = await u.ctx.post("/api/me/notifications/read", { form: { id: "all" }, headers: { origin: "https://evil.example" }, maxRedirects: 0 });
    expect(xs.status()).toBe(403);

    // Email copies can be turned off.
    expect(await (await u.ctx.get("/profile")).text()).toContain("Email copies are on.");
    const off = await postForm(u.ctx, baseURL!, "/api/me/notifications/email", { email: "off" });
    expect(off.headers()["location"]).toBe("/profile#notifications");
    expect(await (await u.ctx.get("/profile")).text()).toContain("Email copies are off.");
  });

  test("ordinary users can't reach partner admin", async ({ baseURL }) => {
    const u = await createUser(baseURL!);
    const res = await u.ctx.get("/admin/partners", { maxRedirects: 0 });
    expect([303, 307, 308]).toContain(res.status());
    expect(res.headers()["location"]).toMatch(/\/home$/);
  });
});

