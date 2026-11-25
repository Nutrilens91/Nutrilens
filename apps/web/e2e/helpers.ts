import { readFileSync } from "node:fs";
import { expect, request, type APIRequestContext } from "@playwright/test";
import { OUTBOX_FILE } from "./constants";

export const SEAFOOD = ["fish", "crustaceans", "molluscs"];
export const AMAKA_NEEDS = { conditions: ["hypertension"], sensitivities: SEAFOOD, customAvoid: [] };
export const TUNDE_NEEDS = { conditions: ["diabetes"], sensitivities: ["lactose"], customAvoid: [] };

let ipCounter = 0;
/** A unique fake client IP per simulated person (the test server trusts X-Forwarded-For). */
export function freshIp(): string {
  ipCounter += 1;
  return `10.${(process.pid % 200) + 1}.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}

export function uniqueEmail(tag = "user"): string {
  return `${tag}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}@example.com`;
}

export function uniquePhone(): string {
  return `080${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
}

/** A fresh, cookie-isolated HTTP client — one per simulated person/device. */
export async function client(baseURL: string, ip = freshIp()): Promise<APIRequestContext> {
  return request.newContext({ baseURL, extraHTTPHeaders: { "x-forwarded-for": ip } });
}

export async function postForm(ctx: APIRequestContext, baseURL: string, path: string, form: Record<string, string>) {
  return ctx.post(path, { form, headers: { origin: baseURL }, maxRedirects: 0 });
}

export async function postJson(ctx: APIRequestContext, baseURL: string, path: string, data: unknown) {
  return ctx.post(path, { data, headers: { origin: baseURL, "content-type": "application/json" }, maxRedirects: 0 });
}

interface OutboxMsg {
  channel: "email" | "sms";
  to: string;
  subject: string | null;
  body: string;
}

/** Waits for the newest message to `to` matching `pattern`. */
export async function lastMessage(to: string, pattern?: RegExp): Promise<OutboxMsg> {
  for (let i = 0; i < 50; i++) {
    let lines: string[] = [];
    try {
      lines = readFileSync(OUTBOX_FILE, "utf8").trim().split("\n");
    } catch {
      /* not created yet */
    }
    const msgs = lines.filter(Boolean).map((l) => JSON.parse(l) as OutboxMsg).filter((m) => m.to === to && (!pattern || pattern.test(m.body)));
    if (msgs.length) return msgs[msgs.length - 1]!;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`No message to ${to}`);
}

export function linkToken(body: string, path: string): string {
  // Anchored to the origin, so the emailed link must open `path` itself (not e.g. /api/auth/...).
  const m = new RegExp(`https?:\\/\\/[^/\\s]+${path.replace("/", "\\/")}\\?token=([A-Za-z0-9_.-]+)`).exec(body);
  if (!m) throw new Error(`No ${path} link in message`);
  return m[1]!;
}

export interface TestUser {
  ctx: APIRequestContext;
  email: string;
  password: string;
}

/**
 * Creates a real account through the public flows: sign up → emailed link → confirm →
 * 18+ → consent (or skip) → health needs → finish.
 */
export async function createUser(
  baseURL: string,
  opts: { needs?: object; consent?: boolean; email?: string; password?: string } = {},
): Promise<TestUser> {
  const ctx = await client(baseURL);
  const email = opts.email ?? uniqueEmail();
  const password = opts.password ?? "a long test password";
  const r1 = await postForm(ctx, baseURL, "/api/auth/sign-up", { email });
  expect(r1.status()).toBe(303);
  expect(r1.headers()["location"]).toBe("/check-email");

  const token = linkToken((await lastMessage(email, /verify-email/)).body, "/verify-email");
  const r2 = await postForm(ctx, baseURL, "/api/auth/verify-email", { token, password });
  expect(r2.headers()["location"]).toBe("/onboarding");

  expect((await postForm(ctx, baseURL, "/api/me/age", { adult: "yes" })).status()).toBe(303);
  if (opts.consent === false) {
    expect((await postForm(ctx, baseURL, "/api/me/consent", { action: "skip" })).headers()["location"]).toBe("/home");
  } else {
    await postForm(ctx, baseURL, "/api/me/consent", { action: "grant", agree: "yes" });
    if (opts.needs) expect((await postJson(ctx, baseURL, "/api/me/needs", opts.needs)).status()).toBe(200);
    expect((await postForm(ctx, baseURL, "/api/me/onboarding", {})).headers()["location"]).toBe("/home");
  }
  return { ctx, email, password };
}

/** Remove per-request nonces so two renders of the same page can be compared. */
export function stripNonces(html: string): string {
  return html
    .replace(/nonce="[^"]*"/g, 'nonce=""')
    .replace(/'nonce-[^']*'/g, "'nonce-'")
    // The nonce also appears inside Next's inline RSC payload as an escaped JSON string.
    .replace(/\\"nonce\\":\\"[A-Za-z0-9+/=]*\\"/g, '\\"nonce\\":\\"\\"');
}

/**
 * A page's content independent of streaming order. React streams its payload rows as they
 * resolve, so metadata and body rows can arrive in a different order on two identical renders,
 * and the rows' ids (`1e:`, referenced as `"$1e"`) are numbered in that order. This splits the
 * nonce-free HTML into tags and payload rows, blanks the row ids and sorts: any added, removed
 * or changed text still makes two pages differ.
 */
export function pageContent(html: string): string[] {
  return (
    stripNonces(html)
      // Payload rows are separated by an escaped "\n" inside the inline script strings.
      .split(/(?=<)|\\n/)
      .map((row) => row.replace(/^[0-9a-f]{1,4}:/, "#:").replace(/\$([A-Z@]?)[0-9a-f]{1,4}(?=\\")/g, "$$$1#"))
      .sort()
  );
}

/** A real scan action (scan / typed barcode / search pick), as the app's buttons do it. */
export async function scan(ctx: APIRequestContext, baseURL: string, what: { productId: string } | { barcode: string }, method = "search") {
  const res = await postJson(ctx, baseURL, "/api/scans", { ...what, method });
  return { status: res.status(), body: (await res.json()) as { url?: string; error?: string } };
}

/** Scan ids from the user's own data export. */
export async function myScanIds(ctx: APIRequestContext): Promise<string[]> {
  const data = (await (await ctx.get("/api/me/export")).json()) as { scans: { id: string }[] };
  return data.scans.map((s) => s.id);
}

/**
 * Uploads one photo the way the browser does (server/uploads.ts): ask for a ticket, PUT the
 * bytes to the returned URL (the dev/e2e bucket stand-in), and return the ticket.
 * `type` is the declared content type; the server still sniffs the real bytes later.
 */
export async function uploadTicket(ctx: APIRequestContext, baseURL: string, data: Buffer, type = "image/jpeg"): Promise<string> {
  const res = await ctx.post("/api/uploads", { data: { contentType: type, bytes: data.length }, headers: { origin: baseURL, "content-type": "application/json" } });
  expect(res.status(), await res.text()).toBe(200);
  const t = (await res.json()) as { ticket: string; url: string; headers: Record<string, string> };
  const put = await ctx.fetch(t.url, { method: "PUT", data, headers: { ...t.headers, origin: baseURL } });
  expect(put.status()).toBe(200);
  return t.ticket;
}
