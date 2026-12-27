import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { pageFor, passMfa } from "./browser";
import { E2E_A11Y_ADMIN } from "./constants";
import { AMAKA_NEEDS, createUser, scan } from "./helpers";

/**
 * WCAG 2.2 AA checks with axe-core (Phase 7). axe-core is already installed (it comes with
 * eslint-plugin-jsx-a11y); there is no @axe-core/playwright, so the script is evaluated in the
 * page directly. page.evaluate runs through the DevTools protocol, which the strict CSP does
 * not apply to, so no CSP exception is needed.
 *
 * Lighthouse (lighthouserc.json) checks the public pages again with its own budgets.
 */

const AXE_SOURCE = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];

interface Violation {
  id: string;
  impact: string | null;
  help: string;
  nodes: { target: string[]; failureSummary?: string }[];
}

async function axe(page: Page): Promise<Violation[]> {
  if (!(await page.evaluate(() => "axe" in window))) await page.evaluate(AXE_SOURCE);
  return page.evaluate(async (tags) => {
    const w = window as unknown as { axe: { run: (ctx: Document, opts: object) => Promise<{ violations: Violation[] }> } };
    const r = await w.axe.run(document, { runOnly: { type: "tag", values: tags }, resultTypes: ["violations"] });
    return r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map((n) => ({ target: n.target, failureSummary: n.failureSummary })) }));
  }, TAGS);
}

function report(path: string, violations: Violation[]): string {
  return violations.map((v) => `${path}: [${v.impact}] ${v.id}: ${v.help}\n    ${v.nodes.map((n) => n.target.join(" ")).slice(0, 5).join("\n    ")}`).join("\n");
}

async function check(page: Page, path: string, ready?: (p: Page) => Promise<void>) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  if (ready) await ready(page);
  const v = await axe(page);
  expect(v, report(path, v)).toEqual([]);
}

/** Keyboard basics on any page: the first Tab reaches the skip link, which moves focus to main. */
async function skipLink(page: Page) {
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to content" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#main$/);
}

const PUBLIC = ["/", "/browse", "/browse?q=noodles", "/browse/scan", "/p/noodles", "/compare", "/help/allergies", "/sign-in", "/sign-in/phone", "/sign-up", "/forgot-password", "/check-email", "/offline", "/a-page-that-does-not-exist"];

test.describe("accessibility: public pages", () => {
  for (const path of PUBLIC) {
    test(`axe: ${path}`, async ({ page }) => {
      await check(page, path);
    });
  }

  test("skip link works and focus is always visible", async ({ page }) => {
    await page.goto("/browse");
    await skipLink(page);
    // Every focusable element shows a visible focus indicator (outline or box-shadow).
    await page.goto("/sign-in");
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Tab");
      const visible = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return true;
        const cs = getComputedStyle(el);
        return (cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) >= 2) || cs.boxShadow !== "none";
      });
      expect(visible, `focus ring on tab stop ${i + 1}`).toBe(true);
    }
  });

  test("reduced motion is honoured", async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL, reducedMotion: "reduce" });
    const page = await context.newPage();
    await page.goto("/");
    const anim = await page.evaluate(() => [...document.querySelectorAll("*")].some((el) => getComputedStyle(el).animationName !== "none" && getComputedStyle(el).animationDuration !== "0s"));
    expect(anim).toBe(false);
    await context.close();
  });

  test("pages zoom to 200% and reflow at 320px without horizontal scrolling", async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 640 } });
    const page = await context.newPage();
    for (const path of ["/", "/browse", "/p/noodles", "/sign-in", "/offline"]) {
      await page.goto(path);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, path).toBeLessThanOrEqual(1);
    }
    await context.close();
  });
});

test.describe("accessibility: signed-in shopper", () => {
  test("axe on the main personal pages", async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const u = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    const r = await scan(u.ctx, baseURL!, { productId: "noodles" }, "search");
    expect(r.body.url).toBeTruthy();
    const page = await pageFor(browser, baseURL!, u.ctx);
    const paths = ["/home", "/scan", "/search?q=noodles", r.body.url!, "/result/noodles", "/history", "/insights", "/profile", "/submissions", "/submit"];
    for (const path of paths) await check(page, path);
    await page.goto("/home");
    await skipLink(page);
    await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
    await page.context().close();
  });

  test("form errors are announced and tied to the field", async ({ browser, baseURL }) => {
    const u = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    const page = await pageFor(browser, baseURL!, u.ctx);
    await page.goto("/scan");
    const field = page.getByLabel("Or type the barcode or the product name");
    await field.fill("123");
    await page.getByRole("button", { name: "Look it up" }).click();
    // Next.js adds its own (empty) route-announcer alert to every page, so match the message.
    await expect(page.getByRole("alert").filter({ hasText: "digits" })).toBeVisible();
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(field).toHaveAccessibleDescription(/numbers under the bars.*\S/);
    await expect(field).toBeFocused();
    await page.context().close();
  });
});

/**
 * Admin pages need a staff account. Staff emails are fixed in playwright.config.ts
 * (NUTRILENS_E2E_ADMIN_EMAIL) and each can only be created once per run, so this test uses
 * its own address and skips itself until that address is added to the list there.
 */
const A11Y_ADMIN = E2E_A11Y_ADMIN;

test.describe("accessibility: admin", () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== "desktop", "admin is a desktop tool");
  });

  test("axe on the admin pages", async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const admin = await createUser(baseURL!, { email: A11Y_ADMIN });
    const page = await pageFor(browser, baseURL!, admin.ctx);
    await page.goto("/mfa");
    test.skip(!/secret=/.test(await page.content()), `add ${A11Y_ADMIN} to NUTRILENS_E2E_ADMIN_EMAIL in playwright.config.ts`);
    await passMfa(page);
    for (const path of ["/admin", "/admin/queue", "/admin/products", "/admin/products/new", "/admin/import", "/admin/categories", "/admin/rules", "/admin/rules/new", "/admin/audit", "/admin/users"]) {
      await check(page, path);
    }
    await page.context().close();
  });
});
