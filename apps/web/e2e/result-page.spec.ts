import { expect, test, type Page } from "@playwright/test";
import { pageFor } from "./browser";
import { AMAKA_NEEDS, createUser, postForm, scan } from "./helpers";

/**
 * The result page's layout and its floating "Ask AI" button (2026-12-28): one verdict card with
 * every safety message in it, nutrition next, the rest as rows, and a chat that opens over the
 * result. The server runs with the fixture adviser (RESULT_EXPLAINER=fixture).
 */
const PHONE = { width: 390, height: 844 };
const HYPERTENSION = { conditions: ["hypertension"], sensitivities: [], customAvoid: [] };
const top = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!.y;
const row = (page: Page, title: string) => page.locator("details", { has: page.getByRole("heading", { name: title, exact: true }) }).first();
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe("result page", () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== "desktop", "sets its own screen sizes: runs once");
  });

  test("the day's verdict, the nutrition, then the rows; the bars follow the chosen amount", async ({ browser, baseURL }) => {
    const u = await createUser(baseURL!, { needs: HYPERTENSION });
    const url = (await scan(u.ctx, baseURL!, { productId: "noodles" })).body.url!;
    const page = await pageFor(browser, baseURL!, u.ctx);
    for (const size of [{ width: 320, height: 640 }, PHONE, { width: 1280, height: 800 }]) {
      await page.setViewportSize(size);
      await page.goto(url);
      expect(await fits(page), `${size.width}px`).toBeLessThanOrEqual(1);
    }
    await page.setViewportSize(PHONE);
    expect(await top(page, "fieldset")).toBeLessThan(await top(page, "#nutrition"));
    expect(await top(page, "#nutrition")).toBeLessThan(await top(page, "#alts"));
    const day = row(page, "Your day with this portion");
    const before = await day.locator("summary").innerText();
    await page.getByRole("radio").last().check({ force: true });
    await expect(day.locator("summary")).not.toHaveText(before);
    await expect(row(page, "Why this rating")).not.toHaveAttribute("open", /.*/);
    await page.context().close();
  });

  test("an allergy stop: said once, at the top, with the ingredients open and the conflict marked", async ({ browser, baseURL }) => {
    const u = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    const page = await pageFor(browser, baseURL!, u.ctx);
    await page.setViewportSize(PHONE);
    await page.goto((await scan(u.ctx, baseURL!, { productId: "noodles" })).body.url!);
    await expect(page.getByRole("heading", { name: "Not suitable" })).toHaveCount(1);
    await expect(row(page, "Ingredients")).toHaveAttribute("open", /.*/);
    await expect(row(page, "Ingredients").locator("summary")).toContainText("Conflicts: ");
    await page.context().close();
  });

  test("Ask AI: a sheet on a phone that keeps the conversation; Escape closes it; clear of the tab bar", async ({ browser, baseURL }) => {
    const u = await createUser(baseURL!, { needs: HYPERTENSION });
    expect((await postForm(u.ctx, baseURL!, "/api/me/consent", { action: "ai_grant", agreeAi: "yes" })).status()).toBe(303);
    const page = await pageFor(browser, baseURL!, u.ctx);
    await page.setViewportSize(PHONE);
    await page.goto((await scan(u.ctx, baseURL!, { productId: "noodles" })).body.url!);
    const fab = page.getByRole("link", { name: "Ask AI" });
    const f = (await fab.boundingBox())!;
    const nav = (await page.getByRole("navigation", { name: "Main" }).boundingBox())!;
    expect(f.y + f.height).toBeLessThanOrEqual(nav.y);
    await fab.click();
    const panel = page.getByRole("dialog", { name: "Ask AI" });
    await panel.getByPlaceholder("Ask anything about this product").fill("Can I have it with an egg?");
    await panel.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(panel.getByText("Based on:")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(page).toHaveURL(/\/scans\//);
    await fab.click();
    await expect(panel.getByText("Can I have it with an egg?")).toBeVisible();
    // On a wide screen it is a side panel, and the result beside it still works.
    await panel.getByRole("button", { name: "Close" }).click();
    await page.setViewportSize({ width: 1280, height: 800 });
    await fab.click();
    await page.getByRole("radio").last().check({ force: true });
    await expect(panel).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await page.context().close();
  });

  test("Ask AI with the box unticked: nothing to type in, and where to turn it on", async ({ browser, baseURL }) => {
    const u = await createUser(baseURL!);
    const page = await pageFor(browser, baseURL!, u.ctx);
    await page.setViewportSize(PHONE);
    await page.goto("/result/noodles");
    await page.getByRole("link", { name: "Ask AI" }).click();
    const panel = page.getByRole("dialog", { name: "Ask AI" });
    await expect(panel.getByText("AI advice is turned off")).toBeVisible();
    await expect(panel.getByRole("textbox")).toHaveCount(0);
    await expect(panel.getByRole("link", { name: "Turn it on in your profile" })).toHaveAttribute("href", "/profile#privacy");
    await page.context().close();
  });
});
