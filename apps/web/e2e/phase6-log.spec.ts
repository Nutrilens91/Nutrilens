import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { pageFor } from "./browser";
import { AMAKA_NEEDS, client, createUser, postForm, postJson, scan } from "./helpers";

/**
 * Phase 6A: history and saved (F15, B1/B2), consumption log (F13), insights and CSV (F14).
 * Demo products: noodles (70 g; per 100 g: sugar 3, salt 2.8, 460 kcal), maltC (330 ml; salt
 * not on the label), malt (330 ml; per 100 ml: sugar 12, salt 0.05, 62 kcal).
 */

async function scanId(ctx: APIRequestContext, baseURL: string, productId: string): Promise<string> {
  const r = await scan(ctx, baseURL, { productId }, "search");
  expect(r.status).toBe(200);
  return /^\/scans\/([0-9a-f-]{36})$/.exec(r.body.url!)![1]!;
}

async function exportOf(ctx: APIRequestContext) {
  return (await (await ctx.get("/api/me/export")).json()) as {
    savedProducts: { productId: string }[];
    consumptionLog: { id: string; scanId: string; quantity: number; sugarsG: number | null; saltG: number | null; energyKcal: number | null; eatenAt: string }[];
    notifications: unknown[];
  };
}

async function patchJson(ctx: APIRequestContext, baseURL: string, path: string, data: unknown) {
  return ctx.patch(path, { data, headers: { origin: baseURL, "content-type": "application/json" }, maxRedirects: 0 });
}

test.describe("consumption log, history, insights (HTTP)", () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== "desktop", "HTTP flows run once");
  });

  test("log: idempotent by client id, estimates from the server, tied to the scan (B2, W6)", async ({ baseURL }) => {
    const u = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    const first = await scanId(u.ctx, baseURL!, "noodles");
    const second = await scanId(u.ctx, baseURL!, "malt");

    const clientId = randomUUID();
    const r1 = await postJson(u.ctx, baseURL!, "/api/log", { clientId, scanId: first, quantity: 70 });
    expect(r1.status()).toBe(201);
    const { id } = (await r1.json()) as { id: string };
    // Replay (offline queue): same id, nothing new stored.
    const r2 = await postJson(u.ctx, baseURL!, "/api/log", { clientId, scanId: first, quantity: 70 });
    expect(r2.status()).toBe(200);
    expect(await r2.json()).toEqual({ id });

    let log = (await exportOf(u.ctx)).consumptionLog;
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ id, scanId: first, quantity: 70, sugarsG: 2.1, saltG: 1.96, energyKcal: 322 });

    // Client-sent numbers are refused; more than 3 packs is clamped.
    expect((await postJson(u.ctx, baseURL!, "/api/log", { clientId: randomUUID(), scanId: first, quantity: 70, sugarsG: 0 })).status()).toBe(400);
    expect((await postJson(u.ctx, baseURL!, "/api/log", { clientId: randomUUID(), scanId: second, quantity: 5000 })).status()).toBe(201);
    log = (await exportOf(u.ctx)).consumptionLog;
    expect(log.find((e) => e.scanId === second)?.quantity).toBe(990);

    // The scan page shows the entry for THAT scan only.
    const page = await (await u.ctx.get(`/scans/${first}`)).text();
    expect(page).toContain("You logged this once from this scan.");
    expect(page).toContain("1 pack (70 g)");
  });

  test("log: validation, other people's data and same-origin rules", async ({ baseURL }) => {
    const a = await createUser(baseURL!);
    const b = await createUser(baseURL!);
    const sa = await scanId(a.ctx, baseURL!, "noodles");
    const now = Date.now();
    const bad = [
      { clientId: "x", scanId: sa, quantity: 70 },
      { clientId: randomUUID(), scanId: sa, quantity: 0 },
      { clientId: randomUUID(), scanId: sa, quantity: -1 },
      { clientId: randomUUID(), scanId: sa, quantity: 70, eatenAt: new Date(now + 60 * 60 * 1000).toISOString() },
      { clientId: randomUUID(), scanId: sa, quantity: 70, eatenAt: new Date(now - 400 * 86400_000).toISOString() },
    ];
    for (const body of bad) expect((await postJson(a.ctx, baseURL!, "/api/log", body)).status()).toBe(400);

    // Someone else's scan: 404, as if it didn't exist.
    expect((await postJson(b.ctx, baseURL!, "/api/log", { clientId: randomUUID(), scanId: sa, quantity: 70 })).status()).toBe(404);
    const { id } = (await (await postJson(a.ctx, baseURL!, "/api/log", { clientId: randomUUID(), scanId: sa, quantity: 70 })).json()) as { id: string };
    expect((await patchJson(b.ctx, baseURL!, `/api/log/${id}`, { quantity: 35 })).status()).toBe(404);
    expect((await b.ctx.delete(`/api/log/${id}`, { headers: { origin: baseURL! } })).status()).toBe(404);
    expect((await b.ctx.get(`/insights/entry/${id}`)).status()).toBe(404);

    // Cross-site and non-JSON requests are refused.
    expect((await a.ctx.post("/api/log", { data: { clientId: randomUUID(), scanId: sa, quantity: 70 }, headers: { origin: "https://evil.example" } })).status()).toBe(403);
    expect((await a.ctx.delete(`/api/log/${id}`, { headers: { origin: "https://evil.example" } })).status()).toBe(403);
    expect((await a.ctx.patch(`/api/log/${id}`, { data: "quantity=1", headers: { origin: baseURL!, "content-type": "text/plain" } })).status()).toBe(415);

    // Signed out.
    const anon = await client(baseURL!);
    expect((await postJson(anon, baseURL!, "/api/log", { clientId: randomUUID(), scanId: sa, quantity: 70 })).status()).toBe(401);
    expect((await anon.get("/api/me/log.csv")).status()).toBe(401);
  });

  test("log: edit (quantity, time) recomputes; delete removes", async ({ baseURL }) => {
    const u = await createUser(baseURL!);
    const sc = await scanId(u.ctx, baseURL!, "noodles");
    const { id } = (await (await postJson(u.ctx, baseURL!, "/api/log", { clientId: randomUUID(), scanId: sc, quantity: 70 })).json()) as { id: string };
    const when = new Date(Date.now() - 3 * 86400_000).toISOString();
    expect((await patchJson(u.ctx, baseURL!, `/api/log/${id}`, { quantity: 35, eatenAt: when })).status()).toBe(200);
    const e = (await exportOf(u.ctx)).consumptionLog.find((x) => x.id === id)!;
    expect(e).toMatchObject({ quantity: 35, energyKcal: 161 });
    expect(new Date(e.eatenAt).toISOString()).toBe(when);
    expect((await patchJson(u.ctx, baseURL!, `/api/log/${id}`, {})).status()).toBe(400);

    expect((await u.ctx.delete(`/api/log/${id}`, { headers: { origin: baseURL! } })).status()).toBe(200);
    expect((await exportOf(u.ctx)).consumptionLog.find((x) => x.id === id)).toBeUndefined();
    expect((await u.ctx.delete(`/api/log/${id}`, { headers: { origin: baseURL! } })).status()).toBe(404);
  });

  test("no JavaScript: log, edit and delete with plain forms; a double submit is stored once", async ({ baseURL }) => {
    const u = await createUser(baseURL!);
    const sc = await scanId(u.ctx, baseURL!, "noodles");
    const html = await (await u.ctx.get(`/scans/${sc}`)).text();
    expect(html).toContain("Did you eat this?");
    const clientId = /name="clientId" value="([0-9a-f-]{36})"/.exec(html)![1]!;

    const form = { scanId: sc, clientId, packs: "0.5", eatenAt: "" };
    const r = await postForm(u.ctx, baseURL!, "/api/log", form);
    expect(r.status()).toBe(303);
    expect(r.headers()["location"]).toBe(`/scans/${sc}?m=logged#log`);
    await postForm(u.ctx, baseURL!, "/api/log", form);
    let log = (await exportOf(u.ctx)).consumptionLog;
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ quantity: 35 });

    // Bad amount → back to the scan with a fixed message.
    expect((await postForm(u.ctx, baseURL!, "/api/log", { ...form, clientId: randomUUID(), packs: "lots" })).headers()["location"]).toBe(
      `/scans/${sc}?e=log_invalid#log`,
    );

    // "Not eaten" stores nothing.
    expect(await (await u.ctx.get(`/scans/${sc}?log=no`)).text()).toContain("Okay, nothing logged.");

    // Edit page and form (datetime-local is Nigerian time).
    const id = log[0]!.id;
    expect(await (await u.ctx.get(`/insights/entry/${id}`)).text()).toContain("Edit entry");
    const ed = await postForm(u.ctx, baseURL!, `/api/log/${id}`, { _action: "update", packs: "2", eatenAt: "2026-11-01T13:30", next: `/scans/${sc}` });
    expect(ed.headers()["location"]).toBe(`/scans/${sc}?m=log_updated`);
    log = (await exportOf(u.ctx)).consumptionLog;
    expect(log[0]).toMatchObject({ quantity: 140, energyKcal: 644 });
    expect(new Date(log[0]!.eatenAt).toISOString()).toBe("2026-11-01T12:30:00.000Z");
    // Only our own paths as "next".
    const del = await postForm(u.ctx, baseURL!, `/api/log/${id}`, { _action: "delete", next: "https://evil.example/" });
    expect(del.headers()["location"]).toBe("/insights?m=log_deleted");
    expect((await exportOf(u.ctx)).consumptionLog).toHaveLength(0);
  });

  test("insights: 7/30-day totals, 'at least' when values are missing, safe CSV", async ({ baseURL }) => {
    const u = await createUser(baseURL!);
    expect(await (await u.ctx.get("/insights")).text()).toContain("Nothing logged yet");
    const noodles = await scanId(u.ctx, baseURL!, "noodles");
    const zero = await scanId(u.ctx, baseURL!, "maltC");
    await postJson(u.ctx, baseURL!, "/api/log", { clientId: randomUUID(), scanId: noodles, quantity: 70 });
    await postJson(u.ctx, baseURL!, "/api/log", {
      clientId: randomUUID(),
      scanId: noodles,
      quantity: 70,
      eatenAt: new Date(Date.now() - 20 * 86400_000).toISOString(),
    });
    await postJson(u.ctx, baseURL!, "/api/log", { clientId: randomUUID(), scanId: zero, quantity: 330 });

    const html = await (await u.ctx.get("/insights")).text();
    expect(html).toContain("packaged foods you logged only");
    expect(html).toContain("Last 7 days");
    expect(html).toContain("Last 30 days");
    expect(html).toContain("at least 2 g"); // salt: the Zero Sugar Malt has none on its label
    expect(html).toContain("at least 3.9 g"); // 30 days: 2 × 1.96 g, salt is kept to two decimals
    expect(html).toContain("362 kcal"); // 322 + 40 this week
    expect(html).toContain("Product information, not medical advice");
    expect(html).toContain("Chicken Instant Noodles");

    const csv = await u.ctx.get("/api/me/log.csv");
    expect(csv.status()).toBe(200);
    expect(csv.headers()["cache-control"]).toContain("no-store");
    expect(csv.headers()["content-type"]).toContain("text/csv");
    const lines = (await csv.text()).trim().split("\r\n");
    expect(lines[0]).toBe("id,eaten_at,product_id,product_name,quantity,unit,sugars_g,salt_g,energy_kcal,missing_values,scan_id,carbs_g,fat_g,saturates_g");
    expect(lines).toHaveLength(4);
    expect(lines.some((l) => l.includes(",maltC,Zero Sugar Malt,330,ml,") && l.includes(",yes,"))).toBe(true);
  });

  test("history: every scan, paged, each opened as it was (B1); saved list (F15)", async ({ baseURL }) => {
    const u = await createUser(baseURL!);
    const empty = await (await u.ctx.get("/history")).text();
    expect(empty).toContain("No scans yet");
    expect(await (await u.ctx.get("/history?tab=saved")).text()).toContain("Nothing saved yet");

    const ids: string[] = [];
    for (let i = 0; i < 22; i++) ids.push(await scanId(u.ctx, baseURL!, i % 2 ? "malt" : "noodles"));
    // Search picks are listed under Viewed, apart from barcode scans (fix plan P4-04).
    expect(await (await u.ctx.get("/history?tab=scans")).text()).toContain("No scans yet");
    // With no tab chosen, History opens the first one with something in it (UX audit 2026-11-28).
    expect(await (await u.ctx.get("/history")).text()).toContain(`/scans/${ids[21]}`);
    const p1 = await (await u.ctx.get("/history?tab=viewed")).text();
    expect(p1).toContain(`/scans/${ids[21]}`);
    expect(p1).not.toContain(`/scans/${ids[1]}"`);
    const older = /href="(\/history\?tab=viewed&amp;before=[^"]+)"/.exec(p1)![1]!.replace(/&amp;/g, "&");
    const p2 = await (await u.ctx.get(older)).text();
    expect(p2).toContain(`/scans/${ids[0]}`);
    expect(p2).toContain(`/scans/${ids[1]}`);
    expect(p2).not.toContain(`/scans/${ids[21]}`);

    // Opening a past result doesn't create a scan.
    await u.ctx.get(`/scans/${ids[0]}`);
    expect((await (await u.ctx.get("/api/me/export")).json()).scans).toHaveLength(22);

    // Save from a stored result (form, no JavaScript) and from a live one (JSON); unsave.
    const s1 = await postForm(u.ctx, baseURL!, "/api/saved", { productId: "noodles", action: "save", next: `/scans/${ids[0]}` });
    expect(s1.headers()["location"]).toBe(`/scans/${ids[0]}`);
    expect(await (await u.ctx.get(`/scans/${ids[0]}`)).text()).toContain("Saved ✓ (remove)");
    const s2 = await postJson(u.ctx, baseURL!, "/api/saved", { productId: "maltB" });
    expect(await s2.json()).toEqual({ productId: "maltB", saved: true });
    expect(await (await u.ctx.get("/result/maltB")).text()).toContain("Saved ✓ (remove)");
    const saved = await (await u.ctx.get("/history?tab=saved")).text();
    expect(saved).toContain("Chicken Instant Noodles");
    expect(saved).toContain("Malt Drink, Less Sugar");
    expect((await exportOf(u.ctx)).savedProducts.map((x) => x.productId).sort()).toEqual(["maltB", "noodles"]);

    const del = await u.ctx.delete("/api/saved", { data: { productId: "maltB" }, headers: { origin: baseURL!, "content-type": "application/json" } });
    expect(await del.json()).toEqual({ productId: "maltB", saved: false });
    const rm = await postForm(u.ctx, baseURL!, "/api/saved", { productId: "noodles", action: "remove", next: "//evil.example" });
    expect(rm.headers()["location"]).toBe("/result/noodles");
    expect((await exportOf(u.ctx)).savedProducts).toEqual([]);
    expect((await postJson(u.ctx, baseURL!, "/api/saved", { productId: "no-such-product" })).status()).toBe(404);
    expect((await postJson(u.ctx, baseURL!, "/api/saved", { productId: "<script>" })).status()).toBe(400);

    // Another account sees none of it.
    const other = await createUser(baseURL!);
    expect((await other.ctx.get(`/scans/${ids[0]}`)).status()).toBe(404);
    expect(await (await other.ctx.get("/history")).text()).toContain("No scans yet");
  });
});

test("browser: the stepper and 'Eaten' log through sendLog, then the entry appears", async ({ browser, baseURL }) => {
  const u = await createUser(baseURL!);
  const sc = await scanId(u.ctx, baseURL!, "noodles");
  const page = await pageFor(browser, baseURL!, u.ctx);
  await page.goto(`/scans/${sc}`);
  // With better options on offer the log form is folded under the verdict: open it.
  const fold = page.locator("#log-fold > summary");
  if (await fold.count()) await fold.click();
  await expect(page.getByRole("heading", { name: "Did you eat this?" })).toBeVisible();
  await page.getByRole("button", { name: "More" }).click();
  await expect(page.getByText("1¼ packs (87.5 g)")).toBeVisible();
  await page.getByRole("button", { name: "Less" }).click();
  await page.getByRole("button", { name: "Less" }).click();
  await expect(page.getByText("¾ pack (52.5 g)")).toBeVisible();
  await page.getByRole("button", { name: "Add to my food log" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Logged." })).toBeVisible();
  await expect(page.getByText("You logged this once from this scan.")).toBeVisible();
  const log = (await exportOf(u.ctx)).consumptionLog;
  expect(log).toHaveLength(1);
  expect(log[0]).toMatchObject({ scanId: sc, quantity: 52.5 });
  await page.context().close();
});
