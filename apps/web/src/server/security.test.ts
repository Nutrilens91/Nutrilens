import { describe, expect, it } from "vitest";
import { serializeJsonLd } from "@/lib/json-ld";
import { buildCsp, makeNonce } from "./csp";
import { redactPath, redactRequest } from "./redact";
import { cacheControlFor, isPublicPath, isSameOrigin } from "./route-policy";
import { signSession, verifySession } from "./session-token";

const SECRET = "test-secret-test-secret-test-secret-0000";

describe("session tokens", () => {
  it("round-trips a valid token", async () => {
    const t = await signSession({ sub: "u1", iat: 1000, exp: 2000 }, SECRET);
    expect(await verifySession(t, SECRET, 1500)).toEqual({ sub: "u1", iat: 1000, exp: 2000 });
  });

  it("rejects expired, future-dated, tampered, foreign-key and malformed tokens", async () => {
    const t = await signSession({ sub: "u1", iat: 1000, exp: 2000 }, SECRET);
    expect(await verifySession(t, SECRET, 2000)).toBeNull();
    expect(await verifySession(t, SECRET, 900)).toBeNull();
    const [body, sig] = t.split(".");
    const forged = Buffer.from(JSON.stringify({ sub: "admin", iat: 1000, exp: 2000 })).toString("base64url");
    expect(await verifySession(`${forged}.${sig}`, SECRET, 1500)).toBeNull();
    expect(await verifySession(`${body}.${sig}x`, SECRET, 1500)).toBeNull();
    expect(await verifySession(t, `${SECRET}-other`, 1500)).toBeNull();
    for (const bad of [undefined, "", "a", "a.b.c", "!!!.???", "x".repeat(2000)]) {
      expect(await verifySession(bad, SECRET, 1500)).toBeNull();
    }
  });

  it("refuses short secrets", async () => {
    await expect(signSession({ sub: "u", iat: 0, exp: 1 }, "short")).rejects.toThrow(/32/);
  });
});

describe("CSP (W7/W8)", () => {
  const prod = buildCsp({ nonce: "abc", isDev: false });

  it("is strict in production", () => {
    expect(prod).toContain("script-src 'self' 'nonce-abc' 'strict-dynamic' 'wasm-unsafe-eval'");
    expect(prod).toContain("style-src 'self' 'nonce-abc'");
    expect(prod).toContain("frame-ancestors 'none'");
    expect(prod).toContain("object-src 'none'");
    expect(prod).toContain("base-uri 'self'");
    expect(prod).toContain("form-action 'self'");
    expect(prod).toContain("upgrade-insecure-requests");
    expect(prod).not.toContain("unsafe-inline");
    expect(prod).not.toMatch(/'unsafe-eval'/);
  });

  it("relaxes only what React dev tooling needs in development", () => {
    const dev = buildCsp({ nonce: "abc", isDev: true });
    expect(dev).toContain("'unsafe-eval'");
    expect(dev).not.toContain("upgrade-insecure-requests");
  });

  it("generates unpredictable 128-bit nonces", () => {
    const seen = new Set(Array.from({ length: 200 }, makeNonce));
    expect(seen.size).toBe(200);
    for (const n of seen) expect(Buffer.from(n, "base64")).toHaveLength(16);
  });
});

describe("route cache policy (W1, fail closed)", () => {
  it.each([
    ["/", true],
    ["/p/noodles", true],
    ["/sign-in", true],
    ["/home", false],
    ["/result/noodles", false],
    ["/scans/abc", false],
    ["/api/me", false],
    ["/profile", false],
    ["/brand-new-route", false],
    ["/pricing", false],
  ])("%s public=%s", (path, pub) => {
    expect(isPublicPath(path)).toBe(pub);
    expect(cacheControlFor(path)).toBe(pub ? null : "private, no-store, max-age=0");
  });
});

describe("same-origin check (W8)", () => {
  it("accepts same host and rejects others", () => {
    expect(isSameOrigin("https://nutrilens.ng", "nutrilens.ng")).toBe(true);
    expect(isSameOrigin("http://localhost:3000", "localhost:3000")).toBe(true);
    expect(isSameOrigin("https://evil.example", "nutrilens.ng")).toBe(false);
    expect(isSameOrigin("https://nutrilens.ng.evil.example", "nutrilens.ng")).toBe(false);
    expect(isSameOrigin(null, "nutrilens.ng")).toBe(false);
    expect(isSameOrigin("null", "nutrilens.ng")).toBe(false);
  });
});

describe("JSON-LD escaping (W2/W7)", () => {
  it("cannot break out of the script tag", () => {
    const out = serializeJsonLd({ name: '</script><script>alert(1)</script> &  ' });
    expect(out).not.toContain("<");
    expect(out).not.toContain(">");
    expect(out).not.toContain(" ");
    expect(JSON.parse(out)).toEqual({ name: '</script><script>alert(1)</script> &  ' });
  });
});

describe("log redaction (P8)", () => {
  it("drops cookies and auth, keeps only safe headers, hides query values", () => {
    const r = redactRequest({
      method: "GET",
      path: "/result/x?q=diabetes&token=secret",
      headers: { cookie: "nl_session=abc", authorization: "Bearer x", "user-agent": "UA", "x-forwarded-for": "102.89.3.17, 10.0.0.1", "x-custom": "y" },
    });
    expect(r).toEqual({ method: "GET", path: "/result/x?q=…&token=…", headers: { "user-agent": "UA", "x-forwarded-for": "102.89.3.0" } });
    expect(redactPath("/p/noodles")).toBe("/p/noodles");
  });
});
