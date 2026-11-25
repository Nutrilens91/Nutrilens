import { expect, type APIRequestContext, type Browser, type Page } from "@playwright/test";
import { totpAt } from "../src/server/crypto";

/** A browser page signed in as the given HTTP test user (copies the session cookie). */
export async function pageFor(browser: Browser, baseURL: string, ctx: APIRequestContext): Promise<Page> {
  const context = await browser.newContext({ baseURL });
  await context.addCookies((await ctx.storageState()).cookies);
  return context.newPage();
}

/** Completes staff two-step verification in the browser. */
export async function passMfa(page: Page) {
  await page.goto("/mfa");
  const secret = /secret=([A-Z2-7]+)/.exec(await page.content())![1]!;
  await page.getByLabel(/code/i).fill(totpAt(secret, Math.floor(Date.now() / 30000)));
  await page.getByRole("button", { name: /verify/i }).click();
  await expect(page).toHaveURL(/\/admin$/);
}
