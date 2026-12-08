import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { pageFor } from "./browser";
import { AMAKA_NEEDS, client, createUser, scan, TUNDE_NEEDS } from "./helpers";

/**
 * Phase 7: installable PWA, offline shell, recent results offline, queued logs (W6), and the
 * privacy rules for the offline cache (docs/decisions/0003-offline-cache.md).
 */

async function scanUrl(ctx: APIRequestContext, baseURL: string, productId = "noodles"): Promise<string> {
  const r = await scan(ctx, baseURL, { productId }, "search");
  expect(r.status).toBe(200);
  expect(r.body.url).toMatch(/^\/scans\/[0-9a-f-]{36}$/);
  return r.body.url!;
}

/** Waits until the service worker is installed and controls this page. */
async function controlled(page: Page) {
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  if (!(await page.evaluate(() => !!navigator.serviceWorker.controller))) await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
}

const userCaches = (page: Page) => page.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith("nl-user-")));

/** Navigates while offline; returns false when the browser itself showed a network error. */
async function gotoOffline(page: Page, url: string): Promise<boolean> {
  try {
    await page.goto(url);
    return true;
  } catch {
    return false;
  }
}

test.describe("install (HTTP)", () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== "desktop", "HTTP checks run once");
  });

  test("manifest is installable: standalone, /home start, PNG and maskable icons that exist", async ({ baseURL }) => {
    const anon = await client(baseURL!);
    const res = await anon.get("/manifest.webmanifest");
    expect(res.status()).toBe(200);
    const m = (await res.json()) as { start_url: string; scope: string; display: string; name: string; short_name: string; theme_color: string; background_color: string; icons: { src: string; sizes: string; type: string; purpose?: string }[] };
    expect(m).toMatchObject({ start_url: "/home", scope: "/", display: "standalone", short_name: "NutriLens" });
    expect(m.theme_color).toBe("#4f6548");
    expect(m.background_color).toBe("#b1c1a1");
    const png = m.icons.filter((i) => i.type === "image/png");
    expect(png.some((i) => i.sizes === "192x192" && i.purpose === "any")).toBe(true);
    expect(png.some((i) => i.sizes === "512x512" && i.purpose === "any")).toBe(true);
    expect(png.some((i) => i.sizes === "512x512" && i.purpose === "maskable")).toBe(true);
    for (const icon of [...m.icons.map((i) => i.src), "/icons/apple-touch-icon.png"]) {
      const r = await anon.get(icon);
      expect(r.status(), icon).toBe(200);
      expect(r.headers()["content-type"], icon).toMatch(/^image\//);
    }
  });

  test("iOS: apple-touch-icon and home-screen meta are in every page head", async ({ baseURL }) => {
    const html = await (await (await client(baseURL!)).get("/")).text();
    const tag = (re: RegExp) => html.match(re)?.[0] ?? "";
    expect(tag(/<link[^>]*rel="apple-touch-icon"[^>]*>/)).toContain('href="/icons/apple-touch-icon.png"');
    expect(tag(/<meta[^>]*name="apple-mobile-web-app-title"[^>]*>/)).toContain('content="NutriLens"');
    expect(tag(/<meta[^>]*name="mobile-web-app-capable"[^>]*>/)).toContain('content="yes"');
    expect(tag(/<link[^>]*rel="manifest"[^>]*>/)).toContain('href="/manifest.webmanifest"');
    expect(html).not.toMatch(/maximum-scale|user-scalable=no/);
  });

  test("sw.js: our origin, JavaScript, always revalidated, own strict CSP, no session data", async ({ baseURL }) => {
    const u = await createUser(baseURL!);
    const res = await u.ctx.get("/sw.js");
    expect(res.status()).toBe(200);
    const h = res.headers();
    expect(h["content-type"]).toContain("javascript");
    expect(h["cache-control"]).toContain("no-cache");
    expect(h["content-security-policy"]).toContain("default-src 'self'");
    expect(h["x-nl-scope"]).toBeUndefined();
    expect(h["set-cookie"]).toBeUndefined();
  });

  test("offline scope: personal responses carry it, public pages never do, sign-out clears it", async ({ baseURL }) => {
    const u = await createUser(baseURL!);
    const home = await u.ctx.get("/home");
    const scope = home.headers()["x-nl-scope"];
    expect(scope).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect((await u.ctx.storageState()).cookies.find((c) => c.name === "nl_scope")?.value).toBe(scope);
    // Signed in, /browse redirects to /search (fix plan P4-03); the guest page itself is "/browse?guest=1".
    for (const path of ["/", "/p/noodles", "/browse?guest=1"]) {
      const r = await u.ctx.get(path);
      expect(r.headers()["x-nl-scope"], path).toBeUndefined();
      expect(r.headers()["set-cookie"] ?? "", path).not.toContain("nl_scope=");
    }
    // A different session (even of the same person) gets a different scope.
    const other = await createUser(baseURL!);
    expect((await other.ctx.get("/home")).headers()["x-nl-scope"]).not.toBe(scope);

    const out = await u.ctx.post("/api/auth/sign-out", { headers: { origin: baseURL! }, maxRedirects: 0 });
    expect(out.status()).toBe(303);
    expect(out.headers()["clear-site-data"]).toContain('"storage"');
    expect(out.headers()["clear-site-data"]).toContain('"cache"');
    expect((await u.ctx.storageState()).cookies.find((c) => c.name === "nl_scope")).toBeUndefined();
  });
});

test.describe("offline (browser)", () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== "mobile", "runs once, on the phone viewport");
  });

  test("guest: shell and public pages work offline; personal pages fall back to the offline page", async ({ page, context }) => {
    await page.goto("/p/noodles");
    await controlled(page);
    await page.goto("/p/noodles"); // now through the worker: a public saved copy is kept
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    await context.setOffline(true);
    expect(await gotoOffline(page, "/p/noodles")).toBe(true);
    await expect(page.getByRole("heading", { level: 1 })).not.toHaveText("You're offline");
    await expect(page.getByRole("status").filter({ hasText: "Saved copy" })).toBeVisible();

    expect(await gotoOffline(page, "/history")).toBe(true);
    await expect(page.getByRole("heading", { name: "You're offline" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    await context.setOffline(false);
  });

  test("signed in: a recently opened result opens offline, marked as a saved copy, and only for that session", async ({ browser, baseURL }) => {
    const amaka = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    const url = await scanUrl(amaka.ctx, baseURL!);
    const page = await pageFor(browser, baseURL!, amaka.ctx);
    const context = page.context();

    await page.goto("/home");
    await controlled(page);
    await page.goto(url);
    await expect(page.getByRole("heading", { name: "Not suitable" })).toBeVisible();
    await expect.poll(() => userCaches(page)).toHaveLength(1);

    await context.setOffline(true);
    expect(await gotoOffline(page, url)).toBe(true);
    await expect(page.getByRole("heading", { name: "Not suitable" })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "Saved copy" })).toBeVisible();

    // Never-opened personal pages are not available; the offline page lists the saved result.
    expect(await gotoOffline(page, "/profile")).toBe(true);
    await expect(page.getByRole("heading", { name: "You're offline" })).toBeVisible();
    await expect(page.getByRole("list", { name: "Saved results" }).getByRole("link")).toHaveCount(1);
    await context.setOffline(false);

    // Another person signs in on the same browser (cookies replaced, no sign-out):
    // the first person's saved results are deleted before anything else is shown.
    const tunde = await createUser(baseURL!, { needs: TUNDE_NEEDS });
    await context.clearCookies();
    await context.addCookies((await tunde.ctx.storageState()).cookies);
    await page.goto("/home");
    await expect.poll(() => userCaches(page)).toEqual([]);
    await context.setOffline(true);
    expect(await gotoOffline(page, url)).toBe(true);
    await expect(page.getByText("Contains crayfish")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "You're offline" })).toBeVisible();
    await context.setOffline(false);
    await context.close();
  });

  test("sign out deletes saved results and queued logs from the device", async ({ browser, baseURL }) => {
    const u = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    const url = await scanUrl(u.ctx, baseURL!);
    const page = await pageFor(browser, baseURL!, u.ctx);
    const context = page.context();
    await page.goto("/home");
    await controlled(page);
    await page.goto(url);
    await expect.poll(() => userCaches(page)).toHaveLength(1);

    await page.goto("/profile");
    // Sign out on the profile page, after its confirmation step (UX audit 2026-11-28).
    await page.locator("summary", { hasText: /^Sign out$/ }).click();
    await page.getByRole("button", { name: "Yes, sign out", exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect.poll(() => userCaches(page)).toEqual([]);
    expect(await page.evaluate(() => document.cookie.includes("nl_scope="))).toBe(false);

    await context.setOffline(true);
    await gotoOffline(page, url); // offline page, or the browser's own error page: never the result
    await expect(page.getByText("Contains crayfish")).toHaveCount(0);
    await context.setOffline(false);
    await context.close();
  });
});

test.describe("queued logs (W6)", () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== "mobile", "runs once");
  });

  test("queued entries are replayed on app start, only into the session that queued them", async ({ browser, baseURL }) => {
    const u = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    const url = await scanUrl(u.ctx, baseURL!);
    const scanId = url.split("/").pop()!;
    const page = await pageFor(browser, baseURL!, u.ctx);
    await page.goto("/home");

    const mine = randomUUID();
    const foreign = randomUUID();
    // What sendLog() stores when offline (same IndexedDB layout as src/lib/log-queue.ts).
    await page.evaluate(
      async ({ mine, foreign, scanId }) => {
        const scope = /(?:^|;\s*)nl_scope=([^;]+)/.exec(document.cookie)![1];
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const r = indexedDB.open("nutrilens-offline", 1);
          r.onupgradeneeded = () => r.result.createObjectStore("logs", { keyPath: "clientId" }).createIndex("scope", "scope");
          r.onsuccess = () => resolve(r.result);
          r.onerror = () => reject(r.error);
        });
        const tx = db.transaction("logs", "readwrite");
        const eatenAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
        tx.objectStore("logs").put({ clientId: mine, scope, entry: { clientId: mine, scanId, quantity: 70, eatenAt }, queuedAt: Date.now() });
        tx.objectStore("logs").put({ clientId: foreign, scope: "someoneElsesSession00000", entry: { clientId: foreign, scanId, quantity: 35, eatenAt }, queuedAt: Date.now() });
        await new Promise((r) => (tx.oncomplete = r));
        db.close();
      },
      { mine, foreign, scanId },
    );

    await page.reload(); // app start → replay
    await expect
      .poll(async () => {
        const data = (await (await u.ctx.get("/api/me/export")).json()) as { consumptionLog?: { scanId: string; quantity: number }[] };
        return (data.consumptionLog ?? []).filter((e) => e.scanId === scanId).map((e) => e.quantity);
      })
      .toEqual([70]);
    const left = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const r = indexedDB.open("nutrilens-offline", 1);
          r.onsuccess = () => {
            const req = r.result.transaction("logs").objectStore("logs").count();
            req.onsuccess = () => resolve(req.result);
          };
        }),
    );
    expect(left).toBe(0);
    await page.context().close();
  });
});
