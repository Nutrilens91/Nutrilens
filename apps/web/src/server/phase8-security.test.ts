import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CONDITIONS, DEFAULT_RULES, SENSITIVITIES } from "@nutrilens/rules";
import { connect, migrate, schema, sql, type DbHandle } from "@nutrilens/db";
import { LEGAL_DOCS } from "@/lib/legal";
import { countEvent, EVENT_PATTERN, EVENTS, isAllowedEvent, track } from "./analytics";
import { betaInviteCodes, inviteAccepted } from "./auth";
import {
  evaluateGates,
  GATES,
  latestSignoffs,
  median,
  notFoundRate,
  parseSignoff,
  reviewTurnaround,
  SIGNOFF_ACTION,
  type ReviewEvent,
} from "./launch-gates-core";
import { redactErrorMessage } from "./redact";
import { isSameOrigin } from "./route-policy";
import { safeNext } from "./validate";

/**
 * Phase 8 hardening: checks that cover every route automatically (they read the file system,
 * so a route added tomorrow is held to the same rules), launch-gate maths, analytics privacy
 * and the closed-beta switch. Findings in files owned by others are listed in
 * docs/security/findings.md; tests marked "KNOWN FINDING" pin the current behaviour and fail
 * once it's fixed, so the list gets updated.
 */

const SRC = fileURLToPath(new URL("..", import.meta.url));
const APP = join(SRC, "app");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
const rel = (p: string) => relative(APP, p).split(sep).join("/");
const files = walk(APP);
const routeFiles = files.filter((f) => /[/\\]route\.ts$/.test(f));
const pageFiles = files.filter((f) => /[/\\]page\.tsx$/.test(f));
const read = (f: string) => readFileSync(f, "utf8");

/** Handlers: `export async function POST(` or `export const POST =`. */
function methods(src: string): string[] {
  const out = new Set<string>();
  for (const m of src.matchAll(/export\s+(?:async\s+)?function\s+(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\b/g)) out.add(m[1]!);
  for (const m of src.matchAll(/export\s+const\s+(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\b/g)) out.add(m[1]!);
  return [...out];
}

/** Routes that are meant to work without a session, and why. Anything else must check one. */
const PUBLIC_ROUTES: Record<string, string> = {
  "api/auth/forgot/route.ts": "password reset request (CAPTCHA, generic answer)",
  "api/auth/phone/request/route.ts": "phone code request (CAPTCHA, rate limits)",
  "api/auth/phone/verify/route.ts": "phone code check",
  "api/auth/reset/route.ts": "reset with an emailed token",
  "api/auth/sign-in/route.ts": "sign in",
  "api/auth/sign-up/route.ts": "sign up",
  "api/auth/verify-email/route.ts": "confirm with an emailed token",
  "api/cron/jobs/route.ts": "scheduled job run; needs the CRON_SECRET bearer token, 404 when none is set",
  "api/scans/route.ts": "guests look up barcodes and are sent to the public page",
  "go/[offerId]/route.ts": "outbound partner link to a stored URL only",
  "dev/off/api/v2/product/[file]/route.ts": "dev/e2e stand-in for Open Food Facts; 404 in production",
  "dev/off/search/route.ts": "dev/e2e stand-in for Open Food Facts search; 404 in production",
};

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

describe("every route handler (enumerated from src/app)", () => {
  it("finds the routes, including ones added by other workstreams", () => {
    const names = routeFiles.map(rel);
    expect(names.length).toBeGreaterThan(20);
    expect(names).toContain("api/scans/route.ts");
  });

  it.each(routeFiles.map((f) => [rel(f), f]))("%s: state-changing handlers call crossSite() (W8)", (_name, file) => {
    const src = read(file);
    const mutating = methods(src).filter((m) => MUTATING.has(m));
    if (!mutating.length) return;
    // One same-origin check per state-changing handler.
    expect((src.match(/crossSite\(request\)/g) ?? []).length).toBeGreaterThanOrEqual(mutating.length);
  });

  it.each(routeFiles.map((f) => [rel(f), f]))("%s: checks the session unless listed as public (W9)", (name, file) => {
    if (name in PUBLIC_ROUTES) return;
    const src = read(file);
    expect(/getSession\(\)|require(Session|Onboarded|Staff)\(\)/.test(src), `${name} reads no session; add a check or list it in PUBLIC_ROUTES with a reason`).toBe(true);
  });

  it.each(routeFiles.map((f) => [rel(f), f]))("%s: admin APIs need staff + fresh two-step verification (S5)", (name, file) => {
    if (!name.startsWith("api/admin/")) return;
    const src = read(file);
    expect(/requireStaff\(\)/.test(src) || (/role/.test(src) && /mfaFresh/.test(src))).toBe(true);
  });

  it.each(routeFiles.map((f) => [rel(f), f]))("%s: no open redirects or Host-header URLs", (name, file) => {
    const src = read(file);
    expect(src, name).not.toMatch(/(NextResponse|Response)\.redirect\(/);
    expect(src, name).not.toMatch(/headers\.get\(["']host["']\)/);
    expect(src, name).not.toMatch(/request\.(url|nextUrl\.origin)[^;]*Location/);
    // A Location header may only come from a stored offer URL (go/[offerId]) or seeOther() (relative paths).
    if (/Location:/.test(src)) expect(name).toBe("go/[offerId]/route.ts");
  });

  it.each(routeFiles.map((f) => [rel(f), f]))("%s: never logs request data", (name, file) => {
    expect(read(file), name).not.toMatch(/console\.(log|info|debug|warn|error)\(/);
  });

  it("dev-only routes refuse to run in production", () => {
    for (const f of routeFiles.filter((f) => rel(f).startsWith("dev/"))) expect(read(f)).toMatch(/config\.isProd/);
  });
});

describe("every private page (enumerated)", () => {
  const priv = pageFiles.filter((f) => rel(f).startsWith("(private)/") || rel(f).startsWith("(onboarding)/"));

  it("personal pages check the session themselves, not only in the layout (W9)", () => {
    const missing = priv.filter((f) => !rel(f).startsWith("(private)/admin/") && !/require(Session|Onboarded|Staff)\(\)/.test(read(f))).map(rel);
    expect(missing).toEqual([]);
  });

  it("admin pages call requireStaff() themselves (layouts can be skipped on client navigations)", () => {
    const missing = priv.filter((f) => rel(f).startsWith("(private)/admin/") && !/requireStaff\(\)/.test(read(f))).map(rel);
    expect(missing).toEqual([]);
  });

  it("public pages never import the session or cookies (W2)", () => {
    for (const f of pageFiles.filter((x) => rel(x).startsWith("(public)/"))) {
      const src = read(f);
      expect(src, rel(f)).not.toMatch(/from ["']@\/server\/session["']/);
      expect(src, rel(f)).not.toMatch(/\bcookies\b.*from ["']next\/headers["']/);
    }
  });
});

describe("CSRF origin check (W8)", () => {
  it.each([
    ["https://nutrilens.ng", "nutrilens.ng", true],
    ["https://nutrilens.ng:443", "nutrilens.ng", true],
    ["https://evil.example", "nutrilens.ng", false],
    ["https://nutrilens.ng.evil.example", "nutrilens.ng", false],
    ["null", "nutrilens.ng", false],
    [null, "nutrilens.ng", false],
    ["https://nutrilens.ng", null, false],
    ["http://localhost:3001", "localhost:3000", false],
  ])("origin %s vs host %s → %s", (origin, host, ok) => {
    expect(isSameOrigin(origin, host)).toBe(ok);
  });
});

describe("open redirects (sign-in ?next=)", () => {
  const APP_ORIGIN = "https://nutrilens.ng";
  const lands = (p: string) => new URL(safeNext(p), APP_ORIGIN).origin;

  it.each(["/home", "/scans/abc?x=1", "//evil.example", "/\\evil.example", "https://evil.example", "\\\\evil.example", "/\r\nSet-Cookie: x=1", "javascript:alert(1)"])(
    "%j stays on our origin",
    (p) => {
      expect(lands(p)).toBe(APP_ORIGIN);
    },
  );

  it.each(["/\t/evil.example", "/\n/evil.example", "/\u0000/evil.example", "/x\\..\\\\evil.example"])("refuses control characters and backslashes: %j", (p) => {
    // Browsers delete tabs from URLs, so "/\t/evil.example" would become "//evil.example".
    expect(new URL("/\t/evil.example", APP_ORIGIN).origin).toBe("https://evil.example");
    expect(safeNext(p)).toBe("/home");
  });
});

describe("analytics (P8)", () => {
  it("every event matches the database constraint and the allow-list", () => {
    for (const e of EVENTS) {
      expect(e).toMatch(EVENT_PATTERN);
      expect(isAllowedEvent(e)).toBe(true);
    }
    expect(isAllowedEvent("user.123e4567")).toBe(false);
    expect(isAllowedEvent("scan.method.SCAN")).toBe(false);
    expect(new Set(EVENTS).size).toBe(EVENTS.length);
  });

  it("no event name can reveal a health condition, allergy or personal result", () => {
    const words = [...CONDITIONS, ...SENSITIVITIES, "diabetes", "hypertension", "allerg", "intoleran", "not_suitable", "caution", "health", "needs", "consent", "user", "email", "phone"];
    for (const e of EVENTS) for (const w of words) expect(e, `${e} contains "${w}"`).not.toContain(w.toLowerCase());
  });

  it("track() takes an event name and nothing else", () => {
    expect(track.length).toBe(1);
    // Unknown names are dropped without touching the database (and never throw).
    expect(() => track("nope.nope" as never)).not.toThrow();
  });

  it("call sites only pass literal allow-listed names", () => {
    const sites = files.filter((f) => /\.(ts|tsx)$/.test(f) && /\btrack\(/.test(read(f)));
    for (const f of sites) {
      for (const m of read(f).matchAll(/\btrack\(([^)]*)\)/g)) {
        const arg = m[1]!.trim();
        // A string literal, a template over a fixed union, or a ternary of literals: never a variable from the request.
        expect(arg, `${rel(f)}: track(${arg})`).toMatch(/^(["`]|found \?|r\.ok \?)/);
        expect(arg, rel(f)).not.toMatch(/userId|session\.|productId|barcode|email|phone|ip\b|clientIp/);
      }
    }
  });
});

describe("closed-beta invite switch", () => {
  it("is off unless codes are configured", () => {
    expect(betaInviteCodes("")).toEqual([]);
    expect(betaInviteCodes(undefined)).toEqual([]);
    expect(inviteAccepted(undefined, [])).toBe(true);
  });

  it("ignores short codes and compares case-insensitively", () => {
    const codes = betaInviteCodes(" lag-2026-a7q3 , short, ABJ-2026-K2M9 ");
    expect(codes).toEqual(["LAG-2026-A7Q3", "ABJ-2026-K2M9"]);
    expect(inviteAccepted("lag-2026-a7q3", codes)).toBe(true);
    expect(inviteAccepted(" ABJ-2026-K2M9 ", codes)).toBe(true);
    expect(inviteAccepted("LAG-2026-A7Q", codes)).toBe(false);
    expect(inviteAccepted("", codes)).toBe(false);
    expect(inviteAccepted(undefined, codes)).toBe(false);
    expect(inviteAccepted("x".repeat(500), codes)).toBe(false);
  });
});

describe("launch gates: rules", () => {
  it("lists the six plan gates and the readiness items", () => {
    expect(GATES.filter((g) => g.planGate).map((g) => g.id)).toEqual([
      "security_findings",
      "dietitian_rules",
      "dpia_privacy",
      "verified_skus",
      "not_found_rate",
      "review_turnaround",
    ]);
    for (const id of ["legal_review", "ndpc_steps", "restore_drill", "load_test", "allergen_words"]) expect(GATES.some((g) => g.id === id)).toBe(true);
  });

  it("not-found rate excludes mistyped barcodes and is null without data", () => {
    expect(notFoundRate({ hit: 0, offHit: 0, miss: 0 })).toEqual({ rate: null, total: 0 });
    expect(notFoundRate({ hit: 50, offHit: 15, miss: 35 }).rate).toBeCloseTo(0.35);
  });

  it("median", () => {
    expect(median([])).toBeNull();
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it("review turnaround pairs each submission with its next decision", () => {
    const h = (n: number) => new Date(Date.UTC(2026, 10, 1) + n * 3_600_000);
    const now = h(24 * 20);
    const since = h(0);
    const ev: ReviewEvent[] = [
      // A: confirmed → fix requested after 10 h → resubmitted → approved after 30 h
      { target: "submission:a", action: "submission.confirmed", at: h(1) },
      { target: "submission:a", action: "submission.claimed", at: h(2) },
      { target: "submission:a", action: "submission.fix_requested", at: h(11) },
      { target: "submission:a", action: "submission.resubmitted", at: h(20) },
      { target: "submission:a", action: "submission.approved", at: h(50) },
      // B: confirmed then withdrawn: not counted
      { target: "submission:b", action: "submission.confirmed", at: h(1) },
      { target: "submission:b", action: "submission.withdrawn", at: h(3) },
      // C: rejected after 100 h
      { target: "submission:c", action: "submission.confirmed", at: h(5) },
      { target: "submission:c", action: "submission.rejected", at: h(105) },
      // D: still waiting, for more than 48 h
      { target: "submission:d", action: "submission.confirmed", at: h(24 * 10) },
      // E: decided before the window: not counted
      { target: "submission:e", action: "submission.confirmed", at: h(-30) },
      { target: "submission:e", action: "submission.approved", at: h(-1) },
    ];
    const r = reviewTurnaround(ev, since, now);
    expect(r.hours.sort((a, b) => a - b)).toEqual([10, 30, 100]);
    expect(r.medianHours).toBe(30);
    expect(r.waiting).toBe(1);
    expect(r.waitingOverTarget).toBe(1);
  });

  it("sign-off form validation", () => {
    const ctx = { knownVersions: new Set(["2026.11.3", "2026.11.4"]), today: "2026-11-16" };
    const ok = { gate: "restore_drill", outcome: "met", signedBy: "Ada Obi (SRE)", date: "2026-11-15", evidence: "drill-2026-11-15.txt" };
    expect(parseSignoff(ok, ctx).ok).toBe(true);
    expect(parseSignoff({ ...ok, gate: "verified_skus" }, ctx).ok).toBe(false); // measured, can't be signed
    expect(parseSignoff({ ...ok, gate: "nope" }, ctx).ok).toBe(false);
    expect(parseSignoff({ ...ok, date: "2026-11-17" }, ctx).ok).toBe(false); // future
    expect(parseSignoff({ ...ok, date: "15/11/2026" }, ctx).ok).toBe(false);
    expect(parseSignoff({ ...ok, signedBy: " " }, ctx).ok).toBe(false);
    expect(parseSignoff({ ...ok, evidence: "" }, ctx).ok).toBe(false); // "met" needs evidence
    expect(parseSignoff({ ...ok, outcome: "not_met", evidence: "" }, ctx).ok).toBe(true);
    expect(parseSignoff({ ...ok, gate: "dietitian_rules", version: "1.0" }, ctx).ok).toBe(false);
    const d = parseSignoff({ ...ok, gate: "dietitian_rules", version: "2026.11.4" }, ctx);
    expect(d.ok && d.value.version).toBe("2026.11.4");
    const ctl = parseSignoff({ ...ok, signedBy: "Ada\u0000\u001b[31m Obi" }, ctx);
    expect(ctl.ok && ctl.value.signedBy).toBe("Ada[31m Obi");
  });

  it("the newest sign-off per gate wins", () => {
    const m = latestSignoffs([
      { actorId: null, createdAt: new Date(2), metadata: { gate: "load_test", outcome: "not_met", signedBy: "B", date: "2026-11-02" } },
      { actorId: null, createdAt: new Date(1), metadata: { gate: "load_test", outcome: "met", signedBy: "A", date: "2026-11-01" } },
      { actorId: null, createdAt: new Date(1), metadata: { gate: "bogus" } },
    ]);
    expect(m.size).toBe(1);
    expect(m.get("load_test")?.signedBy).toBe("B");
  });
});

describe("launch gates and analytics against a real (embedded) database", () => {
  let h: DbHandle;
  const now = new Date();
  const day = (offset: number) => new Date(now.getTime() + offset * 86_400_000).toISOString().slice(0, 10);

  beforeAll(async () => {
    h = await connect();
    await migrate(h.db);
  }, 60_000);
  afterAll(async () => {
    await h?.close();
  });

  it("an empty database meets nothing, and says why", async () => {
    const r = await evaluateGates(h.db, now);
    expect(r.allMet).toBe(false);
    expect(r.activeRulesVersion).toBe(DEFAULT_RULES.version);
    const by = Object.fromEntries(r.gates.map((g) => [g.id, g]));
    expect(by.verified_skus!.status).toBe("not_met");
    expect(by.not_found_rate!.status).toBe("unknown");
    expect(by.review_turnaround!.status).toBe("unknown");
    for (const g of r.gates.filter((x) => x.kind === "signoff" && x.id !== "learned_ranking")) expect(g.status, g.id).toBe("not_met");
    // Nothing to sign while options are ordered by the rules alone.
    expect(by.learned_ranking).toMatchObject({ status: "met", value: "Not in use: RECOMMENDER is rules" });
  });

  it("the learned ordering needs a live model and a sign-off that names it", async () => {
    const db = h.db;
    const gate = async () => (await evaluateGates(db, now, { recommender: "ml" })).gates.find((g) => g.id === "learned_ranking")!;
    const sign = (evidence: string) =>
      db.insert(schema.auditLog).values({ action: SIGNOFF_ACTION, target: "launch:learned_ranking", metadata: { gate: "learned_ranking", outcome: "met", signedBy: "Tester", date: day(0), evidence } });
    expect(await gate()).toMatchObject({ status: "not_met", value: "RECOMMENDER is ml, but no ranking model is live" });
    await db.insert(schema.recModels).values({ version: "ranker-2026.12.1", kind: "ranker", status: "live", metrics: {} });
    expect((await gate()).status).toBe("not_met");
    await sign("audit clean, model card filed for ranker-2026.12.1");
    expect(await gate()).toMatchObject({ status: "met" });
    // A promoted model is a different model: the old sign-off no longer counts.
    await db.update(schema.recModels).set({ status: "retired" });
    await db.insert(schema.recModels).values({ version: "ranker-2026.12.2", kind: "ranker", status: "live", metrics: {} });
    const after = await gate();
    expect(after.status).toBe("not_met");
    expect(after.value).toContain("ranker-2026.12.2");
    expect((await evaluateGates(db, now, { recommender: "ab" })).gates.find((g) => g.id === "learned_ranking")!.status).toBe("not_met");
    expect((await evaluateGates(db, now, { recommender: "rules" })).gates.find((g) => g.id === "learned_ranking")!.status).toBe("met");
  });

  it("measures SKUs, not-found rate and turnaround from live data", async () => {
    const db = h.db;
    await db.execute(sql`INSERT INTO categories (id, name, kind) VALUES ('t-cat', 'Test', 'food') ON CONFLICT DO NOTHING`);
    await db.execute(
      sql`INSERT INTO products (id, status, category_id) SELECT 'p-' || g, 'verified', 't-cat' FROM generate_series(1, 501) g`,
    );
    await db.execute(sql`UPDATE products SET merged_into_id = 'p-1' WHERE id = 'p-2'`); // merged: not counted
    // Each with a live version; three more verified in bulk, which isn't a pack check (audit 2026-11-28).
    await db.execute(sql`INSERT INTO products (id, status, category_id) SELECT 'b-' || g, 'verified', 't-cat' FROM generate_series(1, 3) g`);
    await db.execute(
      sql`INSERT INTO product_versions (product_id, version_no, status, category_id, kind, name, brand, label_basis, completeness, needs_second_review, source, review_note)
          SELECT id, 1, 'live', 't-cat', 'food', 'Test ' || id, 'Test', '100g', 6, false, 'nutrilens',
                 CASE WHEN id LIKE 'b-%' THEN 'Bulk-verified from Open Food Facts data' ELSE NULL END FROM products WHERE category_id = 't-cat'`,
    );
    await db.execute(sql`UPDATE products p SET current_version_id = v.id FROM product_versions v WHERE v.product_id = p.id AND p.category_id = 't-cat'`);
    await db.insert(schema.lookupStats).values([
      { day: day(0), outcome: "hit", count: 60 },
      { day: day(-3), outcome: "off_hit", count: 10 },
      { day: day(-5), outcome: "miss", count: 30 },
      { day: day(-5), outcome: "invalid", count: 500 },
      { day: day(-20), outcome: "miss", count: 10_000 }, // outside the 14 days
    ]);
    const t = (hoursAgo: number) => new Date(now.getTime() - hoursAgo * 3_600_000);
    await db.insert(schema.auditLog).values([
      { action: "submission.confirmed", target: "submission:x", createdAt: t(30) },
      { action: "submission.approved", target: "submission:x", createdAt: t(20) },
      { action: "submission.confirmed", target: "submission:y", createdAt: t(100) },
      { action: "submission.rejected", target: "submission:y", createdAt: t(10) },
      { action: "submission.confirmed", target: "submission:z", createdAt: t(5) },
      { action: "submission.duplicate", target: "submission:z", createdAt: t(1) },
    ]);
    const r = await evaluateGates(db, now);
    const by = Object.fromEntries(r.gates.map((g) => [g.id, g]));
    expect(by.verified_skus!.status).toBe("met");
    expect(by.verified_skus!.value).toBe("500 checked against the pack");
    expect(by.not_found_rate!.status).toBe("met"); // 30 / 100 = 30%
    expect(by.not_found_rate!.value).toContain("30.0%");
    expect(by.review_turnaround!.status).toBe("met"); // 10 h, 90 h, 4 h → median 10 h
    expect(by.review_turnaround!.value).toContain("10.0 h");
  });

  it("dietitian sign-off counts only for the live rules version; legal gates need final pages", async () => {
    const db = h.db;
    const sign = (gate: string, extra: Record<string, unknown> = {}) =>
      db.insert(schema.auditLog).values({ action: SIGNOFF_ACTION, target: `launch:${gate}`, metadata: { gate, outcome: "met", signedBy: "Tester", date: day(0), evidence: "doc", ...extra } });
    await sign("dietitian_rules", { version: "2000.01.1" });
    await sign("allergen_words", { version: DEFAULT_RULES.version });
    await sign("dpia_privacy");
    await sign("restore_drill", { date: day(-200) });
    await sign("load_test");
    let by = Object.fromEntries((await evaluateGates(db, now)).gates.map((g) => [g.id, g]));
    expect(by.dietitian_rules!.status).toBe("not_met");
    expect(by.dietitian_rules!.value).toContain(`rules ${DEFAULT_RULES.version} are live`);
    expect(by.allergen_words!.status).toBe("met");
    expect(by.restore_drill!.status).toBe("not_met"); // too old
    expect(by.load_test!.status).toBe("met");
    // Privacy policy page is still a draft, so the DPIA gate can't be met yet.
    expect(LEGAL_DOCS.privacy.status).toBe("draft");
    expect(by.dpia_privacy!.status).toBe("not_met");

    await sign("dietitian_rules", { version: DEFAULT_RULES.version });
    by = Object.fromEntries((await evaluateGates(db, now)).gates.map((g) => [g.id, g]));
    expect(by.dietitian_rules!.status).toBe("met");

    // A later "not met" (e.g. a new high finding) overrides an earlier "met".
    await sign("security_findings");
    await sign("security_findings", { outcome: "not_met", note: "1 high open" });
    by = Object.fromEntries((await evaluateGates(db, now)).gates.map((g) => [g.id, g]));
    expect(by.security_findings!.status).toBe("not_met");
  });

  it("analytics stores counters only: no column can hold a person", async () => {
    await countEvent(h.db, "scan.method.scan", now);
    await countEvent(h.db, "scan.method.scan", now);
    await countEvent(h.db, "not.allowed" as never, now);
    const rows = await h.db.select().from(schema.analyticsDaily);
    expect(rows).toEqual([{ day: day(0), event: "scan.method.scan", count: 2 }]);
    const cols = (await h.db.execute(sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'analytics_daily' ORDER BY column_name`)) as unknown as {
      rows: { column_name: string }[];
    };
    expect(cols.rows.map((c) => c.column_name)).toEqual(["count", "day", "event"]);
    // The database refuses free-text event names too.
    await expect(h.db.execute(sql`INSERT INTO analytics_daily (day, event, count) VALUES (current_date, 'Amaka Obi', 1)`)).rejects.toThrow();
  });

  it("database error messages carry query parameters, and the log redactor removes them", async () => {
    const err = await h.db
      .insert(schema.users)
      .values({ email: "secret.person@example.com", role: "nope" as never })
      .then(() => null, (e: unknown) => e as Error);
    // users.role has a CHECK constraint, so this fails; the message carries the email.
    expect(err).toBeInstanceOf(Error);
    expect(err!.message).toContain("secret.person@example.com");
    const logged = redactErrorMessage(err);
    expect(logged).not.toContain("secret.person@example.com");
    expect(logged).toContain("params: [redacted]");
  });
});
