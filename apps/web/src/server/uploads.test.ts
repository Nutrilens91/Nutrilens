import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, migrate, schema, type DbHandle } from "@nutrilens/db";
import type { Session } from "./session";

/** Direct-to-storage uploads: tickets, quarantine, once-only use (server/uploads.ts). */

process.env.JOBS_INLINE = "0";
const UPLOADS = mkdtempSync(join(tmpdir(), "nl-direct-"));
process.env.UPLOAD_DIR = UPLOADS;

let h: DbHandle;
let up: typeof import("./uploads");
let store: typeof import("./storage");

const session = (userId: string): Session => ({ sessionId: userId, userId, role: "user", onboarded: true, mfaFresh: true });
async function person(email: string) {
  const [u] = await h.db.insert(schema.users).values({ email, onboardedAt: new Date(), ageConfirmedAt: new Date() }).returning();
  return session(u!.id);
}

beforeAll(async () => {
  h = await connect();
  await migrate(h.db);
  (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
  up = await import("./uploads");
  store = await import("./storage");
}, 60_000);

afterAll(async () => {
  await h?.close();
  rmSync(UPLOADS, { recursive: true, force: true });
});

describe("tickets", () => {
  it("are bound to one account, one type and size, and expire", () => {
    const { ticket, t } = up.makeTicket("user-a", "image/jpeg", 1234);
    expect(up.readTicket("user-a", ticket)).toEqual(t);
    expect(up.readTicket("user-b", ticket)).toBeNull();
    expect(up.readTicket("user-a", ticket.replace(".1234.", ".9999."))).toBeNull();
    expect(up.readTicket("user-a", ticket.replace(".j.", ".p."))).toBeNull();
    expect(up.readTicket("user-a", ticket, (t.exp + 1) * 1000)).toBeNull();
    expect(up.readTicket("user-a", "../../etc/passwd")).toBeNull();
    expect(up.readTicket("user-a", 42)).toBeNull();
  });
});

describe("issueUpload", () => {
  it("refuses other file types, empty files and photos over 10 MB", async () => {
    const s = await person("types@example.com");
    expect(await up.issueUpload(s, { contentType: "image/svg+xml", bytes: 10 })).toMatchObject({ ok: false, status: 415 });
    expect(await up.issueUpload(s, { contentType: "text/html", bytes: 10 })).toMatchObject({ ok: false, status: 415 });
    expect(await up.issueUpload(s, { contentType: "image/jpeg", bytes: 0 })).toMatchObject({ ok: false, status: 400 });
    expect(await up.issueUpload(s, { contentType: "image/jpeg", bytes: 11 * 1024 * 1024 })).toMatchObject({ ok: false, status: 413 });
    const ok = await up.issueUpload(s, { contentType: "image/png", bytes: 500 });
    expect(ok).toMatchObject({ ok: true });
    if (ok.ok) expect(ok.url).toMatch(/^\/dev\/uploads\?t=/);
  });
});

describe("takeUpload", () => {
  it("returns the quarantined bytes once, to the ticket's owner only, and deletes them", async () => {
    const owner = await person("owner@example.com");
    const other = await person("other@example.com");
    const data = Buffer.from("pretend photo bytes");
    const { ticket, t } = up.makeTicket(owner.userId, "image/jpeg", data.length);
    await store.storage().put(up.quarantineKey(t.id), data, "image/jpeg");

    expect(await up.takeUpload(other, ticket)).toBeNull();
    const got = await up.takeUpload(owner, ticket);
    expect(got?.equals(data)).toBe(true);
    expect(await store.storage().get(up.quarantineKey(t.id))).toBeNull();
    expect(await up.takeUpload(owner, ticket)).toBeNull();
  });

  it("refuses an upload whose size doesn't match the ticket", async () => {
    const owner = await person("size@example.com");
    const { ticket, t } = up.makeTicket(owner.userId, "image/jpeg", 10);
    await store.storage().put(up.quarantineKey(t.id), Buffer.alloc(20), "image/jpeg");
    expect(await up.takeUpload(owner, ticket)).toBeNull();
    expect(await store.storage().get(up.quarantineKey(t.id))).toBeNull();
  });
});
