import { describe, expect, it } from "vitest";
import { pickClientIp, proxyConfigFrom } from "./client-ip";

/** Findings F-02 and F-03: per-IP rate limits must use an address the client can't choose. */

const from = (h: Record<string, string>) => (n: string) => h[n] ?? null;

describe("client IP for rate limits", () => {
  it("reads the proxy setting from the environment", () => {
    expect(proxyConfigFrom({})).toEqual({ mode: "none", hops: 1 });
    expect(proxyConfigFrom({ TRUST_PROXY: "0" })).toEqual({ mode: "none", hops: 1 });
    expect(proxyConfigFrom({ TRUST_PROXY: "1", TRUST_PROXY_HOPS: "2" })).toEqual({ mode: "xff", hops: 2 });
    expect(proxyConfigFrom({ TRUST_PROXY: "1", TRUST_PROXY_HOPS: "zero" })).toEqual({ mode: "xff", hops: 1 });
    expect(proxyConfigFrom({ VERCEL: "1" }).mode).toBe("vercel");
  });

  it("without a trusted proxy, ignores X-Forwarded-For completely", () => {
    expect(pickClientIp(from({ "x-forwarded-for": "1.2.3.4" }), { mode: "none", hops: 1 })).toBe("direct");
  });

  it("takes the entry our proxy added, not the one the client wrote (F-03)", () => {
    const cfg = { mode: "xff" as const, hops: 1 };
    // The client sent "X-Forwarded-For: 6.6.6.6"; our edge appended the real address.
    expect(pickClientIp(from({ "x-forwarded-for": "6.6.6.6, 102.89.3.17" }), cfg)).toBe("102.89.3.17");
    expect(pickClientIp(from({ "x-forwarded-for": "102.89.3.17" }), cfg)).toBe("102.89.3.17");
    // Two proxies (CDN → load balancer): the CDN's entry is second from the right.
    expect(pickClientIp(from({ "x-forwarded-for": "6.6.6.6, 102.89.3.17, 10.0.0.2" }), { mode: "xff", hops: 2 })).toBe("102.89.3.17");
    expect(pickClientIp(from({}), cfg)).toBe("unknown");
  });

  it("on Vercel, prefers Vercel's own header", () => {
    const cfg = { mode: "vercel" as const, hops: 1 };
    expect(pickClientIp(from({ "x-vercel-forwarded-for": "102.89.3.17", "x-forwarded-for": "6.6.6.6" }), cfg)).toBe("102.89.3.17");
    expect(pickClientIp(from({ "x-real-ip": "102.89.3.18" }), cfg)).toBe("102.89.3.18");
  });
});
