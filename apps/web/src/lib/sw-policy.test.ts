import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { isPublicPath } from "@/server/route-policy";
import { outcomeFor, shouldQueueStatus } from "./log-queue";
import * as policy from "./sw-policy";

const ORIGIN = "https://nutrilens.ng";
const SCAN = "/scans/0b6f7c3e-8a51-4c52-9d0f-3f5f1c2a9b7e";
const SCOPE = "AbCdEfGhIjKlMnOpQrStUv01";

/** Loads public/sw.js in a sandbox and returns the policy it exposes for this test. */
function loadWorkerPolicy() {
  const src = readFileSync(fileURLToPath(new URL("../../public/sw.js", import.meta.url)), "utf8");
  const listeners: string[] = [];
  const self: Record<string, unknown> = { addEventListener: (type: string) => listeners.push(type), location: { origin: ORIGIN } };
  vm.runInNewContext(src, { self, URL, Set, Map, Promise, Response: class {}, Headers: class {}, console });
  return { p: self.__nlPolicy as typeof policy & { isPublicPath: (p: string) => boolean }, listeners };
}

const nav = (path: string, method = "GET") => ({ url: ORIGIN + path, method, mode: "navigate" });
const sub = (path: string, method = "GET") => ({ url: ORIGIN + path, method, mode: "cors" });

const CASES: [ReturnType<typeof nav>, policy.Route][] = [
  // Personal results: per-user cache.
  [nav(SCAN), "nav-user"],
  [nav(`${SCAN}?from=history`), "nav-user"],
  [nav(`${SCAN}/extra`), "nav-network"],
  [nav("/scans/not-a-uuid"), "nav-network"],
  // Other personal pages: never stored.
  [nav("/home"), "nav-network"],
  [nav("/history"), "nav-network"],
  [nav("/profile"), "nav-network"],
  [nav("/insights"), "nav-network"],
  [nav("/result/noodles"), "nav-network"],
  [nav("/notifications"), "nav-network"],
  [nav("/admin"), "nav-network"],
  [nav("/admin/queue"), "nav-network"],
  [nav("/administrator"), "nav-network"],
  [nav("/dev/outbox"), "nav-network"],
  [nav("/mfa"), "nav-network"],
  [nav("/onboarding"), "nav-network"],
  [nav("/offline"), "nav-network"],
  // Auth pages are public but never stored.
  [nav("/sign-in"), "nav-network"],
  [nav("/sign-in/phone"), "nav-network"],
  [nav("/sign-up"), "nav-network"],
  [nav("/verify-email?token=x"), "nav-network"],
  [nav("/reset-password?token=x"), "nav-network"],
  [nav("/forgot-password"), "nav-network"],
  [nav("/check-email"), "nav-network"],
  // Public pages: saved copies allowed.
  [nav("/"), "nav-public"],
  [nav("/browse"), "nav-public"],
  [nav("/browse?q=noodles"), "nav-public"],
  [nav("/browse/scan"), "nav-public"],
  [nav("/p/noodles"), "nav-public"],
  [nav("/help/allergies"), "nav-public"],
  [nav("/compare"), "nav-public"],
  // APIs: never touched, except auth mutations which wipe personal data first.
  [sub("/api/me"), "bypass"],
  [sub("/api/log", "POST"), "bypass"],
  [nav("/api/me/export"), "nav-network"],
  [nav("/api/auth/sign-out", "POST"), "auth-mutation"],
  [nav("/api/auth/sign-out-all", "POST"), "auth-mutation"],
  [sub("/api/auth/sign-in", "POST"), "auth-mutation"],
  [sub("/api/auth/sign-up", "POST"), "auth-mutation"],
  [sub("/api/auth/sign-in", "GET"), "bypass"],
  // Static assets.
  [sub("/_next/static/chunks/app-123.js"), "static"],
  [sub("/_next/static/media/font.woff2"), "static"],
  [sub("/icons/icon-192.png"), "static"],
  [sub("/_next/image?url=x"), "bypass"],
  [sub("/vendor/zxing_reader.wasm"), "bypass"],
  [sub("/sw.js"), "bypass"],
  // RSC / data requests and other origins are not ours.
  [sub("/home?_rsc=abc"), "bypass"],
  [sub(SCAN), "bypass"],
  [{ url: "https://challenges.cloudflare.com/x", method: "GET", mode: "navigate" }, "bypass"],
  [{ url: "https://evil.example/scans/0b6f7c3e-8a51-4c52-9d0f-3f5f1c2a9b7e", method: "GET", mode: "navigate" }, "bypass"],
];

describe("service-worker cache policy", () => {
  it.each(CASES)("classify %o → %s", (req, route) => {
    expect(policy.classify(req, ORIGIN)).toBe(route);
  });

  it("stores public pages only when route-policy also calls them public (fail closed)", () => {
    for (const [req, route] of CASES) {
      if (route === "nav-public") expect(isPublicPath(new URL(req.url).pathname), req.url).toBe(true);
    }
  });

  it("never stores a personal page other than a scan result", () => {
    for (const [req, route] of CASES) {
      const path = new URL(req.url).pathname;
      if (!isPublicPath(path) && route !== "bypass" && route !== "auth-mutation" && route !== "static") {
        expect(["nav-user", "nav-network"], req.url).toContain(route);
        if (route === "nav-user") expect(path.startsWith("/scans/")).toBe(true);
      }
    }
  });

  it("only stores clean same-origin HTML 200s, with a session scope for personal results", () => {
    const ok = { status: 200, type: "basic", redirected: false, contentType: "text/html; charset=utf-8", scope: null };
    expect(policy.isStorable(ok, "nav-public")).toBe(true);
    expect(policy.isStorable({ ...ok, scope: SCOPE }, "nav-public")).toBe(false);
    expect(policy.isStorable(ok, "nav-user")).toBe(false);
    expect(policy.isStorable({ ...ok, scope: SCOPE }, "nav-user")).toBe(true);
    expect(policy.isStorable({ ...ok, scope: "short" }, "nav-user")).toBe(false);
    expect(policy.isStorable({ ...ok, status: 404 }, "nav-public")).toBe(false);
    expect(policy.isStorable({ ...ok, type: "opaqueredirect", status: 0 }, "nav-public")).toBe(false);
    expect(policy.isStorable({ ...ok, redirected: true }, "nav-public")).toBe(false);
    expect(policy.isStorable({ ...ok, contentType: "application/json" }, "nav-public")).toBe(false);
    expect(policy.isStorable({ ...ok, scope: SCOPE }, "nav-network")).toBe(false);
  });

  it("keys personal results without their query string", () => {
    expect(policy.cacheKey(`${ORIGIN}${SCAN}?a=1#x`, "nav-user")).toBe(`${ORIGIN}${SCAN}`);
    expect(policy.cacheKey(`${ORIGIN}/browse?q=rice#x`, "nav-public")).toBe(`${ORIGIN}/browse?q=rice`);
  });

  it("reads only a well-formed scope cookie", () => {
    expect(policy.readScopeCookie(`a=1; nl_scope=${SCOPE}; b=2`)).toBe(SCOPE);
    expect(policy.readScopeCookie("nl_scope=bad value")).toBeNull();
    expect(policy.readScopeCookie("x_nl_scope=" + SCOPE)).toBeNull();
    expect(policy.readScopeCookie("")).toBeNull();
    expect(policy.readScopeCookie(undefined)).toBeNull();
  });

  it("deletes other sessions' caches and old versions, keeps the current ones", () => {
    const names = [policy.CACHE.shell, policy.CACHE.static, policy.CACHE.public, policy.CACHE.meta, "nl-shell-old", "nl-public-old", `nl-user-2-${SCOPE}`, "nl-user-someoneElse1234567", `nl-user-${SCOPE}`, "other-app"];
    expect(policy.staleCaches(names, SCOPE).sort()).toEqual(["nl-public-old", "nl-shell-old", "nl-user-someoneElse1234567", `nl-user-${SCOPE}`].sort());
    expect(policy.staleCaches(names, null)).toContain(`nl-user-2-${SCOPE}`);
    expect(policy.staleCaches(names, null)).not.toContain("other-app");
  });

  it("caps saved results at 20 and 7 days", () => {
    const now = Date.UTC(2026, 10, 16);
    const day = 86_400_000;
    const entries = Array.from({ length: 25 }, (_, i) => ({ key: `k${i}`, storedAt: now - i * 60_000 }));
    entries.push({ key: "old", storedAt: now - 8 * day }, { key: "future", storedAt: now + day }, { key: "zero", storedAt: 0 });
    const gone = policy.evictions(entries, now, policy.LIMITS.userEntries, policy.LIMITS.userMaxAgeMs);
    expect(gone).toEqual(expect.arrayContaining(["old", "future", "zero", "k20", "k21", "k22", "k23", "k24"]));
    expect(gone).toHaveLength(8);
    expect(policy.isFresh(now - 6 * day, now, policy.LIMITS.userMaxAgeMs)).toBe(true);
    expect(policy.isFresh(now - 8 * day, now, policy.LIMITS.userMaxAgeMs)).toBe(false);
  });

  it("finds the offline page's static assets", () => {
    const html = '<link rel="stylesheet" href="/_next/static/css/a.css"/><script src="/_next/static/chunks/b.js" async=""></script><link rel="preload" href="/_next/static/media/f.woff2"/><img src="/_next/image?x"/><script src="/_next/static/chunks/b.js"></script>';
    expect(policy.assetsIn(html)).toEqual(["/_next/static/css/a.css", "/_next/static/chunks/b.js", "/_next/static/media/f.woff2"]);
  });
});

describe("public/sw.js agrees with sw-policy.ts", () => {
  const { p, listeners } = loadWorkerPolicy();

  it("registers the worker events", () => {
    expect(listeners).toEqual(expect.arrayContaining(["install", "activate", "fetch", "message", "sync"]));
  });

  it("has the same version, cache names, limits and scope names", () => {
    expect(p.SW_VERSION).toBe(policy.SW_VERSION);
    expect({ ...p.CACHE }).toEqual({ ...policy.CACHE });
    expect({ ...p.LIMITS }).toEqual({ ...policy.LIMITS });
    expect(p.SCOPE_COOKIE).toBe(policy.SCOPE_COOKIE);
    expect(p.SCOPE_HEADER).toBe(policy.SCOPE_HEADER);
  });

  it.each(CASES)("classify %o the same way", (req, route) => {
    expect(p.classify(req, ORIGIN)).toBe(route);
  });

  it("has the same idea of public paths as route-policy", () => {
    const paths = ["/", "/browse", "/browse/scan", "/p/x", "/help", "/help/a", "/about", "/legal/terms", "/sign-in", "/sign-up", "/check-email", "/verify-email", "/forgot-password", "/reset-password", "/compare", "/privacy", "/terms", "/disclosure", "/manifest.webmanifest", "/robots.txt", "/sitemap.xml", "/vendor/x.wasm", "/home", "/scans/x", "/admin", "/api/me", "/offline", "/history"];
    for (const path of paths) expect(p.isPublicPath(path), path).toBe(isPublicPath(path));
  });

  it("makes the same storage, eviction and stale-cache decisions", () => {
    const ok = { status: 200, type: "basic", redirected: false, contentType: "text/html", scope: null as string | null };
    for (const route of ["nav-public", "nav-user", "nav-network"] as const) {
      for (const res of [ok, { ...ok, scope: SCOPE }, { ...ok, status: 302 }, { ...ok, type: "opaque" }]) {
        expect(p.isStorable(res, route)).toBe(policy.isStorable(res, route));
      }
    }
    const now = 1_000_000_000;
    const entries = Array.from({ length: 30 }, (_, i) => ({ key: `k${i}`, storedAt: now - i * 3_600_000 * 7 }));
    expect([...p.evictions(entries, now, 20, policy.LIMITS.userMaxAgeMs)].sort()).toEqual(policy.evictions(entries, now, 20, policy.LIMITS.userMaxAgeMs).sort());
    const names = ["nl-shell-x", policy.CACHE.shell, `nl-user-2-${SCOPE}`, "nl-user-other00000000000000"];
    expect([...p.staleCaches(names, SCOPE)]).toEqual(policy.staleCaches(names, SCOPE));
    expect(p.cacheKey(`${ORIGIN}${SCAN}?q=1`, "nav-user")).toBe(policy.cacheKey(`${ORIGIN}${SCAN}?q=1`, "nav-user"));
  });
});

describe("offline log queue decisions", () => {
  it("queues only transient failures of a live send", () => {
    expect([502, 503, 504].every(shouldQueueStatus)).toBe(true);
    expect([200, 400, 401, 404, 500].some(shouldQueueStatus)).toBe(false);
  });

  it("on replay: removes sent and permanently refused entries, keeps the rest", () => {
    expect(outcomeFor(200)).toBe("sent");
    expect(outcomeFor(201)).toBe("sent");
    expect(outcomeFor(400)).toBe("rejected");
    expect(outcomeFor(404)).toBe("rejected");
    expect(outcomeFor(422)).toBe("rejected");
    for (const s of [401, 403, 408, 429, 500, 503]) expect(outcomeFor(s), String(s)).toBe("retry");
  });
});
