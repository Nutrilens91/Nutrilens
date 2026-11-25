import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, eq, migrate, schema, withUser, type DbHandle } from "@nutrilens/db";
import { decrypt, encrypt, keyIdOf, parseKeyring, reencrypt } from "./crypto";
import { rekeyAll } from "./rekey-core";

/** Finding F-04: HEALTH_DATA_KEY can be rotated without losing data (docs/runbooks/key-rotation.md). */

const K1 = randomBytes(32).toString("base64");
const K2 = randomBytes(32).toString("base64");

describe("keyring", () => {
  it("HEALTH_DATA_KEY alone is k1 and still writes the v1 format (older deployments can read it)", () => {
    const ring = parseKeyring(undefined, K1);
    expect(ring.current).toBe("k1");
    const enc = encrypt("hello", ring, "health:a");
    expect(enc.startsWith("v1:")).toBe(true);
    // Same as the old single-key call.
    expect(decrypt(enc, K1, "health:a")).toBe("hello");
    expect(decrypt(encrypt("hello", K1, "health:a"), ring, "health:a")).toBe("hello");
  });

  it("the first key in HEALTH_DATA_KEYS writes, with its id; every key reads", () => {
    const ring = parseKeyring(`k2:${K2},k1:${K1}`, undefined);
    const old = encrypt("old", K1, "scan:u");
    const fresh = encrypt("new", ring, "scan:u");
    expect(keyIdOf(old)).toBe("k1");
    expect(keyIdOf(fresh)).toBe("k2");
    expect(fresh.startsWith("v2:k2:")).toBe(true);
    expect(decrypt(old, ring, "scan:u")).toBe("old");
    expect(decrypt(fresh, ring, "scan:u")).toBe("new");
    // Without k1, old values can't be read (and the error names the key id, not the key).
    expect(() => decrypt(old, parseKeyring(`k2:${K2}`, undefined), "scan:u")).toThrow(/k1 is not in the keyring/);
  });

  it("a wrong owner (associated data) still fails", () => {
    const ring = parseKeyring(`k2:${K2},k1:${K1}`, undefined);
    expect(() => decrypt(encrypt("x", ring, "health:a"), ring, "health:b")).toThrow();
  });

  it("re-encrypts only what isn't on the current key", () => {
    const ring = parseKeyring(`k2:${K2},k1:${K1}`, undefined);
    const old = encrypt("x", K1, "mfa:u");
    const moved = reencrypt(old, ring, "mfa:u")!;
    expect(keyIdOf(moved)).toBe("k2");
    expect(decrypt(moved, ring, "mfa:u")).toBe("x");
    expect(reencrypt(moved, ring, "mfa:u")).toBeNull();
  });

  it("refuses bad configuration without echoing keys", () => {
    expect(() => parseKeyring(undefined, undefined)).toThrow(/No health data key/);
    expect(() => parseKeyring("k2:short", undefined)).toThrow(/k2 is not 32 bytes/);
    expect(() => parseKeyring(`K 2:${K2}`, undefined)).toThrow(/id a-z0-9/);
    expect(() => parseKeyring(`k2:${K2},k2:${K1}`, undefined)).toThrow(/appears twice/);
    expect(() => parseKeyring(`k1:${K2}`, K1)).toThrow(/differs/);
    try {
      parseKeyring("k2:short", undefined);
    } catch (e) {
      expect((e as Error).message).not.toContain("short");
    }
  });
});

describe("re-encryption run (embedded database)", () => {
  let h: DbHandle;
  const ids: string[] = [];
  beforeAll(async () => {
    h = await connect();
    await migrate(h.db);
    for (const email of ["r1@example.com", "r2@example.com", "r3@example.com"]) {
      const [u] = await h.db.insert(schema.users).values({ email, mfaSecretEnc: null }).returning();
      ids.push(u!.id);
      await withUser(h.db, u!.id, async (tx) => {
        await tx.insert(schema.healthProfiles).values({ userId: u!.id, dataEnc: encrypt('{"conditions":[]}', K1, `health:${u!.id}`) });
        await tx.insert(schema.scans).values({ userId: u!.id, productId: "noodles", resultEnc: encrypt('{"v":1}', K1, `scan:${u!.id}`) });
      });
    }
    await h.db.update(schema.users).set({ mfaSecretEnc: encrypt("JBSWY3DPEHPK3PXP", K1, `mfa:${ids[0]}`) }).where(eq(schema.users.id, ids[0]!));
  }, 60_000);
  afterAll(async () => h?.close());

  it("dry run counts and changes nothing; the real run moves everything to k2; a second run does nothing", async () => {
    const ring = parseKeyring(`k2:${K2},k1:${K1}`, undefined);
    const dry = await rekeyAll(h.db, ring, { dryRun: true });
    expect(dry).toMatchObject({ users: 3, byKey: { k1: 7 }, rewritten: 0, failed: 0 });

    const run = await rekeyAll(h.db, ring, { batch: 2 });
    expect(run).toMatchObject({ users: 3, rewritten: 7, failed: 0 });

    const again = await rekeyAll(h.db, ring, {});
    expect(again).toMatchObject({ byKey: { k2: 7 }, rewritten: 0, failed: 0 });

    // Readable with k2 alone: k1 can be retired.
    const k2only = parseKeyring(`k2:${K2}`, undefined);
    for (const id of ids) {
      const [p] = await withUser(h.db, id, (tx) => tx.select().from(schema.healthProfiles));
      expect(JSON.parse(decrypt(p!.dataEnc, k2only, `health:${id}`))).toEqual({ conditions: [] });
    }
    const [u] = await h.db.select().from(schema.users).where(eq(schema.users.id, ids[0]!));
    expect(decrypt(u!.mfaSecretEnc!, k2only, `mfa:${ids[0]}`)).toBe("JBSWY3DPEHPK3PXP");
  });

  it("values no key can open are counted as failed and left alone", async () => {
    const ring = parseKeyring(`k3:${randomBytes(32).toString("base64")}`, undefined);
    const r = await rekeyAll(h.db, ring, {});
    expect(r.failed).toBe(7);
    expect(r.rewritten).toBe(0);
  });
});
