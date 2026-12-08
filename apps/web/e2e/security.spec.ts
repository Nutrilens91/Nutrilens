import { expect, test } from "@playwright/test";
import { AMAKA_NEEDS, client, createUser, myScanIds, pageContent, postForm, scan, stripNonces, TUNDE_NEEDS } from "./helpers";

/**
 * Web-specific risk tests (IMPLEMENTATION_PLAN.md §4.6), now with real accounts.
 * A failure here means personal data could leak.
 */

test.describe("HTTP security", () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== "desktop", "HTTP checks run once");
  });

  test("W1: personal pages are never shareable-cached, and differ per user", async ({ baseURL }) => {
    const amaka = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    const tunde = await createUser(baseURL!, { needs: TUNDE_NEEDS });

    for (const path of ["/home", "/result/noodles", "/profile", "/api/me", "/api/me/export"]) {
      const res = await amaka.ctx.get(path);
      expect(res.status(), path).toBe(200);
      const cc = res.headers()["cache-control"] ?? "";
      expect(cc, path).toContain("private");
      expect(cc, path).toContain("no-store");
      expect(cc, path).not.toMatch(/public|s-maxage/);
    }

    const a = await (await amaka.ctx.get("/result/noodles")).text();
    const t = await (await tunde.ctx.get("/result/noodles")).text();
    expect(a).toContain("Your health profile says you have a crustacean allergy. This product contains crayfish");
    expect(a).toContain("Not suitable");
    expect(t).not.toContain("crustacean allergy");
    expect(t).toContain("Moderate match");
  });

  test("W1: personal API needs a session; unknown routes fail closed", async ({ baseURL }) => {
    const anon = await client(baseURL!);
    const r0 = await anon.get("/api/me");
    expect(r0.status()).toBe(401);
    expect(r0.headers()["cache-control"]).toContain("no-store");
    const r1 = await anon.get("/some-route-nobody-made-yet");
    expect(r1.status()).toBe(404);
    expect(r1.headers()["cache-control"]).toContain("no-store");
  });

  test("private pages redirect without a session; forged cookies don't work", async ({ baseURL }) => {
    const anon = await client(baseURL!);
    const res = await anon.get("/home", { maxRedirects: 0 });
    expect([303, 307]).toContain(res.status());
    expect(res.headers()["location"]).toContain("/sign-in");

    const forged = Buffer.from(JSON.stringify({ sub: "00000000-0000-4000-8000-000000000000", iat: 1, exp: 9e9 })).toString("base64url");
    const res2 = await anon.get("/home", { maxRedirects: 0, headers: { cookie: `nl_session=${forged}.AAAA` } });
    expect(res2.headers()["location"]).toContain("/sign-in");
  });

  test("W2: the public product page is identical for everyone and shows no personal data", async ({ baseURL }) => {
    const anon = await client(baseURL!);
    const amaka = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    const h1 = stripNonces(await (await anon.get("/p/noodles")).text());
    const h2 = stripNonces(await (await amaka.ctx.get("/p/noodles")).text());
    expect(h2.length).toBe(h1.length);
    expect(pageContent(h2)).toEqual(pageContent(h1));
    for (const leak of [amaka.email, "Not suitable", "crustacean allergy", "conflicts with your profile", "For your profile"]) {
      expect(h2).not.toContain(leak);
    }
    expect(h2).toContain("General rating: <strong>Poor</strong>");
  });

  test("W9: another user's scan is indistinguishable from a missing one", async ({ baseURL }) => {
    const amaka = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    const tunde = await createUser(baseURL!, { needs: TUNDE_NEEDS });
    await scan(amaka.ctx, baseURL!, { productId: "malt" });
    await scan(tunde.ctx, baseURL!, { productId: "noodles" });
    const [amakaScan] = await myScanIds(amaka.ctx);
    const [tundeScan] = await myScanIds(tunde.ctx);
    expect(amakaScan && tundeScan).toBeTruthy();

    expect((await amaka.ctx.get(`/scans/${amakaScan}`)).status()).toBe(200);
    expect((await amaka.ctx.get(`/scans/${tundeScan}`)).status()).toBe(404);
    expect((await amaka.ctx.get("/scans/00000000-0000-4000-8000-000000000000")).status()).toBe(404);
    expect((await amaka.ctx.get("/scans/not-a-uuid")).status()).toBe(404);
    // Exports only ever contain the requester's own rows.
    expect(await myScanIds(amaka.ctx)).not.toContain(tundeScan);
  });

  test("W8: state-changing routes reject cross-site and origin-less requests", async ({ baseURL }) => {
    const anon = await client(baseURL!);
    const evil = { origin: "https://evil.example" };
    for (const path of ["/api/auth/sign-in", "/api/auth/sign-up", "/api/auth/forgot", "/api/auth/phone/request", "/api/me/delete"]) {
      expect((await anon.post(path, { form: { email: "a@b.com" }, headers: evil, maxRedirects: 0 })).status(), path).toBe(403);
      expect((await anon.post(path, { form: { email: "a@b.com" }, maxRedirects: 0 })).status(), path).toBe(403);
    }
    const amaka = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    expect((await amaka.ctx.post("/api/auth/sign-out", { headers: evil, maxRedirects: 0 })).status()).toBe(403);
    expect((await amaka.ctx.post("/api/me/needs", { data: { conditions: [], sensitivities: [] }, headers: evil })).status()).toBe(403);
    // A same-origin form post can't fake JSON (content type must be application/json).
    expect((await postForm(amaka.ctx, baseURL!, "/api/me/needs", { conditions: "" })).status()).toBe(415);
    expect((await amaka.ctx.get("/api/me")).status()).toBe(200);
  });

  test("W7/W8: security headers and a fresh CSP nonce on every page", async ({ baseURL }) => {
    const anon = await client(baseURL!);
    const nonces = new Set<string>();
    for (const path of ["/", "/p/noodles", "/sign-in", "/sign-up", "/p/noodles"]) {
      const res = await anon.get(path);
      const h = res.headers();
      const csp = h["content-security-policy"] ?? "";
      expect(csp, path).toContain("frame-ancestors 'none'");
      expect(csp, path).toContain("object-src 'none'");
      expect(csp, path).not.toContain("unsafe-inline");
      const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
      expect(nonce, path).toBeTruthy();
      nonces.add(nonce!);
      expect(await res.text(), path).toContain(`nonce="${nonce}"`);
      expect(h["x-content-type-options"]).toBe("nosniff");
      expect(h["x-frame-options"]).toBe("DENY");
      expect(h["referrer-policy"]).toBe("strict-origin-when-cross-origin");
      expect(h["permissions-policy"]).toContain("camera=(self)");
      expect(h["x-powered-by"]).toBeUndefined();
    }
    expect(nonces.size).toBe(5);
  });

  test("dev outbox is never served by a production build", async ({ baseURL }) => {
    const anon = await client(baseURL!);
    expect((await anon.get("/dev/outbox")).status()).toBe(404);
  });
});
