import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import sharp from "sharp";
import { AMAKA_NEEDS, client, createUser, postJson, scan, TUNDE_NEEDS, uploadTicket } from "./helpers";

/**
 * Phase 8: authorisation sweep over EVERY route, enumerated from the file system at run time,
 * so routes added later (by anyone) are covered without editing this file.
 *
 * For each route handler:
 *  - state-changing methods refuse cross-site and Origin-less requests (W8), signed in or not;
 *  - unless it is a public route, an anonymous caller gets no data (401/403/404, or a
 *    redirect to sign-in);
 *  - dynamic ids that aren't yours are indistinguishable from missing ones (W9).
 * For each admin page: an ordinary signed-in user never gets it.
 * Then concrete cross-user checks on scans, consumption logs, submissions and photos.
 */

const APP = resolve(__dirname, "../src/app");
const ZERO = "00000000-0000-4000-8000-000000000000";

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** "(private)/admin/products/[id]/page.tsx" → "/admin/products/<sample>". */
function urlFor(file: string, sample: (param: string) => string): string {
  const parts = relative(APP, file).split(sep).slice(0, -1);
  const segs = parts.filter((p) => !/^\(.*\)$/.test(p)).map((p) => (/^\[.*\]$/.test(p) ? sample(p.slice(1, -1)) : p));
  return `/${segs.join("/")}`;
}

interface Route {
  file: string;
  path: string;
  methods: string[];
  dynamic: boolean;
}

const ROUTES: Route[] = walk(APP)
  .filter((f) => f.endsWith(`${sep}route.ts`))
  .map((file) => {
    const src = readFileSync(file, "utf8");
    const methods = [...new Set([...src.matchAll(/export\s+(?:async\s+function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => m[1]!))];
    return { file, path: urlFor(file, () => ZERO), methods, dynamic: /\[/.test(relative(APP, file)) };
  })
  .filter((r) => !r.path.startsWith("/dev/"));

/** Work without a session by design (see src/server/phase8-security.test.ts for the reasons). */
const PUBLIC = new Set([
  "/api/auth/forgot",
  "/api/auth/phone/request",
  "/api/auth/phone/verify",
  "/api/auth/reset",
  "/api/auth/sign-in",
  "/api/auth/sign-up",
  "/api/auth/verify-email",
  "/api/scans",
  `/go/${ZERO}`,
]);

const MUTATING = ["POST", "PUT", "PATCH", "DELETE"];

async function call(ctx: APIRequestContext, method: string, path: string, headers: Record<string, string> = {}) {
  const json = method === "PATCH" || method === "DELETE";
  return ctx.fetch(path, {
    method,
    headers: json ? { "content-type": "application/json", ...headers } : headers,
    ...(json ? { data: {} } : method === "GET" ? {} : { form: { x: "1" } }),
    maxRedirects: 0,
  });
}

/** No data: an error status, or a redirect to sign-in / the welcome page. */
function refused(status: number, location: string | undefined): boolean {
  if (status >= 400) return true;
  if (status >= 300 && status < 400) return !!location && (location === "/" || location.startsWith("/sign-in") || location.startsWith("/?"));
  return false;
}

test.describe("Phase 8 authorisation sweep", () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== "desktop", "HTTP checks run once");
  });

  test("the route list was enumerated", () => {
    expect(ROUTES.length).toBeGreaterThan(20);
    expect(ROUTES.map((r) => r.path)).toContain("/api/scans");
  });

  test("W8: every state-changing route refuses cross-site and Origin-less requests", async ({ baseURL }) => {
    const anon = await client(baseURL!);
    const amaka = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    for (const r of ROUTES) {
      for (const m of r.methods.filter((x) => MUTATING.includes(x))) {
        for (const [who, ctx] of [
          ["anonymous", anon],
          ["signed in", amaka.ctx],
        ] as const) {
          const evil = await call(ctx, m, r.path, { origin: "https://evil.example" });
          expect(evil.status(), `${m} ${r.path} (${who}, cross-site)`).toBe(403);
          const none = await call(ctx, m, r.path);
          expect(none.status(), `${m} ${r.path} (${who}, no Origin)`).toBe(403);
        }
      }
    }
    // The session survived all of that.
    expect((await amaka.ctx.get("/api/me")).status()).toBe(200);
  });

  test("W9: anonymous callers get nothing from non-public routes", async ({ baseURL }) => {
    const anon = await client(baseURL!);
    for (const r of ROUTES.filter((x) => !PUBLIC.has(x.path))) {
      for (const m of r.methods) {
        const res = await call(anon, m, r.path, m === "GET" ? {} : { origin: baseURL! });
        expect(refused(res.status(), res.headers()["location"]), `${m} ${r.path} → ${res.status()} ${res.headers()["location"] ?? ""}`).toBe(true);
        expect(res.headers()["cache-control"] ?? "", `${m} ${r.path}`).toContain("no-store");
      }
    }
  });

  test("W9: a signed-in user asking for an id that isn't theirs gets the same answer as for a missing one", async ({ baseURL }) => {
    const tunde = await createUser(baseURL!, { needs: TUNDE_NEEDS });
    for (const r of ROUTES.filter((x) => x.dynamic && !x.path.startsWith("/go/"))) {
      for (const m of r.methods) {
        const res = await call(tunde.ctx, m, r.path, m === "GET" ? {} : { origin: baseURL! });
        // Never a success for an id that doesn't belong to the caller.
        expect(res.status() < 200 || res.status() >= 300, `${m} ${r.path} → ${res.status()}`).toBe(true);
      }
    }
  });

  test("admin pages are never served to an ordinary signed-in user", async ({ baseURL }) => {
    const user = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    const pages = walk(join(APP, "(private)", "admin"))
      .filter((f) => f.endsWith(`${sep}page.tsx`))
      .map((f) => urlFor(f, (p) => (p === "id" && f.includes(`products${sep}`) ? "noodles" : ZERO)));
    expect(pages).toContain("/admin/launch");
    for (const p of pages) {
      const res = await user.ctx.get(p, { maxRedirects: 0 });
      const loc = res.headers()["location"] ?? "";
      expect(res.status() >= 300 && res.status() < 400 ? loc : String(res.status()), p).toMatch(/^\/home|^404$/);
    }
  });

  test("admin data isn't leaked by a client-side navigation request that skips the layout", async ({ baseURL }) => {
    const user = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    // Router state claiming the admin layout is already on screen (as after visiting /admin).
    const tree = ["", { children: ["(private)", { children: ["admin", { children: ["__PAGE__", {}] }] }] }, null, null, true];
    const headers = { rsc: "1", "next-router-state-tree": encodeURIComponent(JSON.stringify(tree)) };
    const checks: { path: string; marker: string; knownFinding?: string }[] = [
      { path: "/admin/products", marker: "Chicken Instant Noodles" },
      { path: "/admin/users", marker: "Users and roles" },
      { path: "/admin/launch", marker: "Record a sign-off" },
      { path: "/admin/audit", marker: "append-only" },
      { path: "/admin/queue", marker: "Review queue" },
    ];
    for (const c of checks) {
      const res = await user.ctx.get(c.path, { headers, maxRedirects: 0 });
      const leaked = res.status() === 200 && (await res.text()).includes(c.marker);
      if (leaked && c.knownFinding) {
        test.info().annotations.push({ type: "security finding", description: `${c.knownFinding}: ${c.path} rendered for a non-staff user via an RSC request (docs/security/findings.md)` });
        continue;
      }
      expect(leaked, `${c.path} leaked to a non-staff user`).toBe(false);
    }
  });

  test("W9: concrete cross-user checks (scans, consumption log, submissions, photos)", async ({ baseURL }) => {
    const amaka = await createUser(baseURL!, { needs: AMAKA_NEEDS });
    const tunde = await createUser(baseURL!, { needs: TUNDE_NEEDS });
    const s = await scan(amaka.ctx, baseURL!, { productId: "malt" });
    expect(s.status).toBe(200);
    const scanId = /\/scans\/([0-9a-f-]{36})/.exec(s.body.url ?? "")?.[1];
    expect(scanId).toBeTruthy();
    expect((await tunde.ctx.get(`/scans/${scanId}`)).status()).toBe(404);

    // Consumption log (when the route exists).
    if (ROUTES.some((r) => r.path === "/api/log")) {
      // Tunde can't log against Amaka's scan.
      const foreign = await postJson(tunde.ctx, baseURL!, "/api/log", { clientId: randomUUID(), scanId, quantity: 50 });
      expect(foreign.status()).toBe(404);
      const own = await postJson(amaka.ctx, baseURL!, "/api/log", { clientId: randomUUID(), scanId, quantity: 50 });
      expect(own.status()).toBe(201);
      const logId = ((await own.json()) as { id: string }).id;
      const patch = await tunde.ctx.fetch(`/api/log/${logId}`, { method: "PATCH", data: { quantity: 1 }, headers: { origin: baseURL!, "content-type": "application/json" } });
      expect(patch.status()).toBe(404);
      const del = await tunde.ctx.fetch(`/api/log/${logId}`, { method: "DELETE", headers: { origin: baseURL!, "content-type": "application/json" }, data: {} });
      expect(del.status()).toBe(404);
      // Amaka's entry is untouched.
      const mine = await amaka.ctx.fetch(`/api/log/${logId}`, { method: "PATCH", data: { quantity: 60 }, headers: { origin: baseURL!, "content-type": "application/json" } });
      expect(mine.status()).toBe(200);
    }

    // Submission photos: owner only.
    const jpeg = (label: string) =>
      sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="700"><rect width="100%" height="100%" fill="#fff"/><text x="40" y="120" font-size="64">${label}</text></svg>`))
        .jpeg()
        .toBuffer();
    const form: Record<string, string> = { barcode: "" };
    for (const slot of ["front", "ingredients", "nutrition"]) form[`photo_${slot}`] = await uploadTicket(amaka.ctx, baseURL!, await jpeg(slot.toUpperCase()));
    // Someone else's ticket is worthless: Tunde can't use Amaka's upload.
    const stolen = await tunde.ctx.post("/api/submissions", { form, headers: { origin: baseURL!, accept: "application/json" } });
    expect(((await stolen.json()) as { code?: string }).code).toBe("upload");
    const sub = await amaka.ctx.post("/api/submissions", { form, headers: { origin: baseURL!, accept: "application/json" } });
    expect(sub.status()).toBe(200);
    const subUrl = ((await sub.json()) as { url: string }).url;
    expect((await tunde.ctx.get(subUrl)).status()).toBe(404);
    const html = await (await amaka.ctx.get(subUrl)).text();
    const photoId = /\/api\/photos\/([0-9a-f-]{36})/.exec(html)?.[1];
    expect(photoId).toBeTruthy();
    expect((await amaka.ctx.get(`/api/photos/${photoId}`)).status()).toBe(200);
    expect((await tunde.ctx.get(`/api/photos/${photoId}`)).status()).toBe(404);
    expect((await (await client(baseURL!)).get(`/api/photos/${photoId}`)).status()).toBe(404);

    // Tunde "withdrawing" Amaka's submission changes nothing.
    await tunde.ctx.post(`${subUrl.replace("/submissions/", "/api/submissions/")}/withdraw`, { headers: { origin: baseURL! }, maxRedirects: 0 });
    expect(await (await amaka.ctx.get(subUrl)).text()).not.toContain("You withdrew this submission.");
  });
});
