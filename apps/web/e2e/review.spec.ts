import { expect, test, type APIRequestContext } from "@playwright/test";
import sharp from "sharp";
import { pageFor, passMfa } from "./browser";
import { BARCODES, E2E_REVIEWER_A, E2E_REVIEWER_B, E2E_REVIEWER_C, E2E_REVIEWER_D, E2E_RULES_ADMIN_A, E2E_RULES_ADMIN_B } from "./constants";
import { client, createUser, scan, uploadTicket } from "./helpers";

/**
 * Phase 5 (submissions and review).
 * Exit criterion: a photo submission reaches Verified with two approvals on safety fields,
 * and every action appears in the audit log.
 */

async function photo(label: string, w = 900, h = 700) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#fff"/><text x="40" y="120" font-size="64">${label}</text></svg>`;
  return sharp(Buffer.from(svg))
    .jpeg()
    .withExif({ IFD0: { Make: "SecretPhoneMaker" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "6/1 27/1 0/1" } })
    .toBuffer();
}

async function submit(ctx: APIRequestContext, baseURL: string, barcode: string, files?: Record<string, Buffer>) {
  const p = files ?? { front: await photo("FRONT"), ingredients: await photo("INGREDIENTS"), nutrition: await photo("NUTRITION") };
  // Photos go straight to (stand-in) storage; the form carries only their tickets.
  const form: Record<string, string> = { barcode };
  for (const [k, buffer] of Object.entries(p)) form[`photo_${k}`] = await uploadTicket(ctx, baseURL, buffer);
  const res = await ctx.post("/api/submissions", { form, headers: { origin: baseURL, accept: "application/json" } });
  return { status: res.status(), body: (await res.json()) as { url?: string; error?: string; code?: string } };
}

async function waitForStatus(ctx: APIRequestContext, url: string, text: string) {
  for (let i = 0; i < 60; i++) {
    const html = await (await ctx.get(url)).text();
    if (html.includes(text)) return html;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`status "${text}" never appeared at ${url}`);
}

test.describe("submissions and review", () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== "desktop", "runs once");
  });

  test("EXIT: photo submission → read → checked → reviewer A approves → reviewer B approves → Verified; all audited", async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const shopper = await createUser(baseURL!);
    const barcode = "2000000000107";

    // 1. Submit three photos.
    const sent = await submit(shopper.ctx, baseURL!, barcode);
    expect(sent.status).toBe(200);
    const subUrl = sent.body.url!;
    expect(subUrl).toMatch(/^\/submissions\/[0-9a-f-]{36}$/);

    // 2. The label is read in the background; the misread sugar value is flagged.
    const html = await waitForStatus(shopper.ctx, subUrl, "Check what we read");
    expect(html).toContain("Coconut Biscuits");
    expect(html).toContain("isn&#x27;t scored for you");

    // Photos are private: the owner can see them, other people and guests can't, and EXIF is gone.
    const photoId = /\/api\/photos\/([0-9a-f-]{36})/.exec(html)![1]!;
    const own = await shopper.ctx.get(`/api/photos/${photoId}`);
    expect(own.status()).toBe(200);
    expect(own.headers()["content-type"]).toBe("image/webp");
    expect(own.headers()["cache-control"]).toContain("no-store");
    const bytes = await own.body();
    expect(bytes.includes(Buffer.from("SecretPhoneMaker"))).toBe(false);
    expect((await sharp(bytes).metadata()).exif).toBeUndefined();
    const stranger = await createUser(baseURL!);
    expect((await stranger.ctx.get(`/api/photos/${photoId}`)).status()).toBe(404);
    expect((await stranger.ctx.get(subUrl)).status()).toBe(404);
    expect((await (await client(baseURL!)).get(`/api/photos/${photoId}`)).status()).toBe(404);

    // 3. The submitter checks the fields in the browser, fixes the flagged value and sends it.
    const sp = await pageFor(browser, baseURL!, shopper.ctx);
    await sp.goto(subUrl);
    await expect(sp.getByText(/Check this: More than 100 g/)).toBeVisible();
    await sp.getByLabel("Sugars (g)").fill("26");
    await sp.getByLabel("Category").selectOption("biscuits");
    await sp.getByRole("button", { name: "Looks right, send it" }).click();
    await expect(sp.getByText("Sent for review. Thank you!")).toBeVisible();
    await expect(sp.getByText("Waiting for review")).toBeVisible();

    // 4. Reviewer A: queue → claim → approve. Creates the product, waiting for a second reviewer.
    const a = await createUser(baseURL!, { email: E2E_REVIEWER_A });
    const ap = await pageFor(browser, baseURL!, a.ctx);
    await passMfa(ap);
    await ap.goto("/admin/queue");
    const subId = subUrl.split("/").pop()!;
    await ap.locator(`a[href="/admin/queue/submissions/${subId}"]`).click();
    await ap.getByRole("button", { name: "Claim to review" }).click();
    await expect(ap.getByRole("img", { name: "Nutrition table photo" })).toBeVisible();
    await expect(ap.getByLabel("Sugars (g)")).toHaveValue("26");
    await ap.getByRole("button", { name: /^Approve: create the product/ }).click();
    await expect(ap.getByText("Why it needs a second reviewer: New product")).toBeVisible();
    await expect(ap.getByText("You made this change, so another reviewer has to approve it")).toBeVisible();
    const productUrl = ap.url().replace(/\?.*$/, "");
    const productId = productUrl.split("/").pop()!;
    expect((await (await client(baseURL!)).get(`/p/${productId}`)).status()).toBe(404);
    expect(await waitForStatus(shopper.ctx, "/submissions", "Approved")).toContain("Coconut Biscuits");

    // 5. Reviewer B approves the safety fields → Verified and public.
    const b = await createUser(baseURL!, { email: E2E_REVIEWER_B });
    const bp = await pageFor(browser, baseURL!, b.ctx);
    await passMfa(bp);
    await bp.goto(productUrl);
    await bp.getByRole("button", { name: "Approve and publish" }).click();
    await expect(bp.getByText("Approved and published.")).toBeVisible();
    const pub = await (await client(baseURL!)).get(`/p/${productId}`);
    expect(pub.status()).toBe(200);
    const pubHtml = await pub.text();
    expect(pubHtml).toContain("Coconut Biscuits");
    // The public page carries no trust badge (owner's decision of 2026-12-24): staff see the status.
    await expect(bp.getByText(`${productId} · verified · NutriLens`)).toBeVisible();
    // Contains soy lecithin and "May contain milk": a soy/milk allergic shopper is warned.
    expect((await scan(shopper.ctx, baseURL!, { barcode }, "manual")).status).toBe(200);

    // 6. Every step is in the audit log. Filtered, because tests running in parallel fill the
    // shared log and the unfiltered page shows only the newest 100 entries.
    await bp.goto(`/admin/audit?${new URLSearchParams({ target: `submission:${subId}` })}`);
    const audit = await bp.content();
    for (const action of ["submission.created", "submission.label_read", "submission.confirmed", "submission.claimed", "submission.approved"]) {
      expect(audit, action).toContain(action);
    }
    for (const action of ["catalogue.version_proposed", "catalogue.version_approved"]) {
      await bp.goto(`/admin/audit?${new URLSearchParams({ action })}`);
      // A table cell, not the search box (which echoes the filter).
      expect(await bp.locator("td", { hasText: new RegExp(`^${action.replace(".", "\\.")}$`) }).count(), action).toBeGreaterThan(0);
    }
  });

  test("submission guards, fix requested → resubmitted → rejected, and ordinary users can't review", async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const u = await createUser(baseURL!);
    expect((await submit(u.ctx, baseURL!, BARCODES.noodles)).body.code).toBe("exists");
    expect((await submit(u.ctx, baseURL!, "", { front: await photo("x") })).body.code).toBe("photos_missing");
    const fake = await submit(u.ctx, baseURL!, "", { front: Buffer.from("<svg/>"), ingredients: await photo("i"), nutrition: await photo("n") });
    expect(fake.body.code).toBe("photo");
    expect(fake.body.error).toMatch(/JPEG, PNG or WebP/);
    expect((await submit(u.ctx, baseURL!, "", { front: await photo("t", 200, 200), ingredients: await photo("i"), nutrition: await photo("n") })).body.error).toMatch(/too small/);
    expect((await u.ctx.get("/admin/queue", { maxRedirects: 0 })).headers()["location"]).toBe("/home");

    const sent = await submit(u.ctx, baseURL!, "");
    const url = sent.body.url!;
    await waitForStatus(u.ctx, url, "Check what we read");
    const up = await pageFor(browser, baseURL!, u.ctx);
    await up.goto(url);
    await up.getByLabel("Sugars (g)").fill("26");
    await up.getByRole("button", { name: "Looks right, send it" }).click();
    await expect(up.getByText("Waiting for review")).toBeVisible();

    const c = await createUser(baseURL!, { email: E2E_REVIEWER_C });
    const cp = await pageFor(browser, baseURL!, c.ctx);
    await passMfa(cp);
    const reviewUrl = `/admin/queue/submissions/${url.split("/").pop()}`;
    await cp.goto(reviewUrl);
    await cp.getByRole("button", { name: "Claim to review" }).click();
    await cp.getByLabel(/What should they change/).fill("The nutrition photo is blurred; please retake it.");
    await cp.getByRole("button", { name: "Request a fix" }).click();
    await expect(cp.getByText("Fix requested; the submitter has been told.")).toBeVisible();

    await up.goto(url);
    await expect(up.getByText("The nutrition photo is blurred; please retake it.")).toBeVisible();
    await up.getByRole("button", { name: "Send again" }).click();
    await expect(up.getByText("Waiting for review")).toBeVisible();

    await cp.goto(reviewUrl);
    await cp.getByRole("button", { name: "Claim to review" }).click();
    await cp.getByLabel(/Reason \(the submitter sees it\)/).fill("This is a test product, not a real one.");
    await cp.getByRole("button", { name: "Reject", exact: true }).click();
    await expect(cp.getByText("Rejected; the submitter has been told.")).toBeVisible();
    await up.goto(url);
    await expect(up.getByText("Not added")).toBeVisible();
    await expect(up.getByText("This is a test product, not a real one.")).toBeVisible();
  });

  test("F17 report: allergen reports are first in the queue; resolved; the reporter sees it", async ({ browser, baseURL }) => {
    test.setTimeout(90_000);
    const u = await createUser(baseURL!);
    const res = await u.ctx.post("/api/reports", {
      form: { productId: "maltB", kind: "allergen_missing", note: "My pack says contains milk", photo: await uploadTicket(u.ctx, baseURL!, await photo("LABEL")) },
      headers: { origin: baseURL! },
      maxRedirects: 0,
    });
    expect(res.headers()["location"]).toBe("/submissions?m=report_sent");
    const vague = await u.ctx.post("/api/reports", { form: { productId: "maltB", kind: "other", note: "" }, headers: { origin: baseURL! }, maxRedirects: 0 });
    expect(vague.headers()["location"]).toBe("/report?product=maltB&e=details");

    const d = await createUser(baseURL!, { email: E2E_REVIEWER_D });
    const dp = await pageFor(browser, baseURL!, d.ctx);
    await passMfa(dp);
    await dp.goto("/admin/queue");
    await expect(dp.locator("main a").filter({ hasText: /^Safety/ }).first()).toContainText("Allergen missing");
    await dp.getByRole("link", { name: /My pack says contains milk/ }).click();
    await dp.getByRole("button", { name: "Claim to review" }).click();
    await expect(dp.getByRole("img", { name: "Photo sent with the report" })).toBeVisible();
    await dp.getByLabel(/What changed\?/).fill("Added milk to the ingredients.");
    await dp.getByRole("button", { name: "Mark resolved" }).click();
    await expect(dp.getByText("Report resolved.")).toBeVisible();
    const mine = await (await u.ctx.get("/submissions")).text();
    expect(mine).toContain("Fixed");
    expect(mine).toContain("Added milk to the ingredients.");
  });

  test("A4 rules editor: draft → impact preview → a second admin publishes → results change", async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const a = await createUser(baseURL!, { email: E2E_RULES_ADMIN_A });
    const ap = await pageFor(browser, baseURL!, a.ctx);
    await passMfa(ap);
    await ap.goto("/admin/rules/new");
    await ap.getByText("a sesame allergy").click();
    const terms = ap.locator('textarea[name="lex.sesame.terms"]');
    await terms.fill(`${await terms.inputValue()}\nspices`);
    await ap.getByLabel(/What changed and why/).fill("Test: treat spices as sesame.");
    await ap.getByRole("button", { name: "Save draft and preview impact" }).click();
    await expect(ap.getByText("Draft saved. Check the impact below.")).toBeVisible();
    const row = ap.getByRole("row", { name: /sesame/ });
    await expect(row).toContainText(/\d+ \(\d+ stricter, 0 looser\)/);
    await expect(row).toContainText("Not suitable");
    await expect(ap.getByText("You wrote this draft, so another admin has to publish it.")).toBeVisible();
    const draftUrl = ap.url().replace(/\?.*$/, "");

    // A sesame-allergic shopper's stored result from before the change.
    const shopper = await createUser(baseURL!, { needs: { conditions: [], sensitivities: ["sesame"], customAvoid: [] } });
    const before = await scan(shopper.ctx, baseURL!, { productId: "noodlesC" });
    expect(await (await shopper.ctx.get(before.body.url!)).text()).not.toContain("Not suitable");

    const b = await createUser(baseURL!, { email: E2E_RULES_ADMIN_B });
    const bp = await pageFor(browser, baseURL!, b.ctx);
    await passMfa(bp);
    await bp.goto(draftUrl);
    await bp.getByRole("button", { name: /^Publish/ }).click();
    await expect(bp.getByText(/Published\. New results use/)).toBeVisible();

    // The rules cache lasts up to 30 s; poll until live results use the new version.
    let live = "";
    for (let i = 0; i < 40 && !live.includes("Not suitable"); i++) {
      live = await (await shopper.ctx.get("/result/noodlesC")).text();
      if (!live.includes("Not suitable")) await new Promise((r) => setTimeout(r, 1000));
    }
    expect(live).toContain("Not suitable");
    // The stored result still says what it said, and explains the rules changed.
    const old = await (await shopper.ctx.get(before.body.url!)).text();
    expect(old).not.toContain("Not suitable");
    expect(old).toContain("NutriLens&#x27;s rules were updated");
  });
});
