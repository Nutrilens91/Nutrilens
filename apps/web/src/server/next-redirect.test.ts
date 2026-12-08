import { describe, expect, it } from "vitest";
import { safeNext, withNext } from "./validate";

/**
 * Admin audit 2026-11-28, item 7: signing in (and the two-step check) sends you back to the page
 * you were going to, through `?next=`, which must only ever be a path on our own site.
 */

const ORIGIN = "https://nutrilens.ng";

describe("safeNext", () => {
  it.each(["/admin", "/admin/queue/reports/3f1c?x=1", "/search?q=milo#top", "/search?q=http://x"])("keeps our own path %j", (p) => {
    expect(safeNext(p)).toBe(p);
    expect(new URL(safeNext(p), ORIGIN).origin).toBe(ORIGIN);
  });

  it.each([
    "//evil.example",
    "///evil.example",
    "/admin//evil",
    "/\\evil.example",
    "\\\\evil.example",
    "https://evil.example",
    "javascript:alert(1)",
    "data:text/html,x",
    "admin",
    "",
    "/\t/evil.example",
    "/\n/evil.example",
    "/ok\u0000",
    "/ok\u007f",
    `/${"a".repeat(1100)}`,
  ])("refuses %j", (p) => {
    expect(safeNext(p)).toBe("/home");
    expect(safeNext(p, "")).toBe("");
  });

  it("refuses anything that isn't a string", () => {
    expect(safeNext(undefined)).toBe("/home");
    expect(safeNext(["/admin"])).toBe("/home");
    expect(safeNext(42, "/admin")).toBe("/admin");
  });
});

describe("withNext", () => {
  it("adds a safe next, encoded", () => {
    expect(withNext("/sign-in", "/admin")).toBe("/sign-in?next=%2Fadmin");
    expect(withNext("/sign-in", "/admin/queue?x=1&y=2")).toBe("/sign-in?next=%2Fadmin%2Fqueue%3Fx%3D1%26y%3D2");
    expect(withNext("/sign-in", "/admin", { e: "bad_credentials" })).toBe("/sign-in?e=bad_credentials&next=%2Fadmin");
  });

  it("drops an unsafe next or the page's own default", () => {
    expect(withNext("/sign-in", "//evil.example")).toBe("/sign-in");
    expect(withNext("/sign-in", "https://evil.example", { e: "bad_credentials" })).toBe("/sign-in?e=bad_credentials");
    expect(withNext("/sign-in", "/home")).toBe("/sign-in");
    expect(withNext("/sign-in", null)).toBe("/sign-in");
    expect(withNext("/mfa", "/admin", {}, "/admin")).toBe("/mfa");
    expect(withNext("/mfa", "/admin/verify", {}, "/admin")).toBe("/mfa?next=%2Fadmin%2Fverify");
  });

  it("a next carried through sign-in and the two-step check still lands on our site", () => {
    const signIn = withNext("/sign-in", withNext("/mfa", "/admin/queue", {}, "/admin"));
    const next = new URL(signIn, ORIGIN).searchParams.get("next");
    expect(next).toBe("/mfa?next=%2Fadmin%2Fqueue");
    expect(safeNext(next)).toBe(next);
  });
});
