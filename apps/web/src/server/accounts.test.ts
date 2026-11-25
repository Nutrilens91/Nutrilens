import { describe, expect, it } from "vitest";
import { scansToCsv } from "@/lib/csv";
import {
  base32Decode,
  base32Encode,
  decrypt,
  encrypt,
  hashPassword,
  passwordProblem,
  randomCode,
  randomToken,
  totpAt,
  verifyPassword,
  verifyTotp,
} from "./crypto";
import { buildCsp } from "./csp";
import { normalizeEmail, normalizeNigerianPhone, parseGuestHistory, parseNeeds, safeNext } from "./validate";

const KEY = Buffer.alloc(32, 7).toString("base64");

describe("passwords", () => {
  it("hash with scrypt and verify", async () => {
    const h = await hashPassword("correct horse battery");
    expect(h).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(await verifyPassword("correct horse battery", h)).toBe(true);
    expect(await verifyPassword("correct horse batterY", h)).toBe(false);
    expect(await verifyPassword("x", "garbage")).toBe(false);
  });

  it("salts every hash", async () => {
    expect(await hashPassword("same password here")).not.toBe(await hashPassword("same password here"));
  });

  it("rejects short, very long and common passwords", () => {
    expect(passwordProblem("short")).toMatch(/10/);
    expect(passwordProblem("x".repeat(129))).toMatch(/128/);
    expect(passwordProblem("Password123")).toMatch(/common/);
    expect(passwordProblem("aaaaaaaaaaaa")).toMatch(/guess/);
    expect(passwordProblem("jollof rice on sunday")).toBeNull();
  });
});

describe("tokens and codes", () => {
  it("are random and well-formed", () => {
    const t = new Set(Array.from({ length: 100 }, randomToken));
    expect(t.size).toBe(100);
    for (const x of t) expect(x).toMatch(/^[A-Za-z0-9_-]{43}$/);
    for (let i = 0; i < 200; i++) expect(randomCode()).toMatch(/^\d{6}$/);
  });
});

describe("health-data encryption (AES-256-GCM)", () => {
  it("round-trips", () => {
    const c = encrypt('{"conditions":["diabetes"]}', KEY, "health:u1");
    expect(c).not.toContain("diabetes");
    expect(decrypt(c, KEY, "health:u1")).toBe('{"conditions":["diabetes"]}');
  });

  it("is bound to its owner: a ciphertext copied to another user fails", () => {
    const c = encrypt("secret", KEY, "health:u1");
    expect(() => decrypt(c, KEY, "health:u2")).toThrow();
  });

  it("detects tampering and wrong keys", () => {
    const c = encrypt("secret", KEY, "a");
    const parts = c.split(":");
    parts[3] = Buffer.from("tampered").toString("base64");
    expect(() => decrypt(parts.join(":"), KEY, "a")).toThrow();
    expect(() => decrypt(c, Buffer.alloc(32, 8).toString("base64"), "a")).toThrow();
  });

  it("uses a fresh IV every time", () => {
    expect(encrypt("x", KEY, "a")).not.toBe(encrypt("x", KEY, "a"));
  });
});

describe("TOTP (RFC 6238)", () => {
  // RFC 6238 test secret "12345678901234567890" (SHA-1), truncated to 6 digits.
  const secret = base32Encode(Buffer.from("12345678901234567890"));

  it("matches the RFC test vectors", () => {
    expect(secret).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(totpAt(secret, Math.floor(59 / 30))).toBe("287082");
    expect(totpAt(secret, Math.floor(1111111109 / 30))).toBe("081804");
    expect(totpAt(secret, Math.floor(1234567890 / 30))).toBe("005924");
  });

  it("accepts ±1 step of drift and rejects others", () => {
    const now = 1234567890 * 1000;
    const step = Math.floor(1234567890 / 30);
    expect(verifyTotp(secret, totpAt(secret, step), now)).toBe(step);
    expect(verifyTotp(secret, totpAt(secret, step - 1), now)).toBe(step - 1);
    expect(verifyTotp(secret, totpAt(secret, step - 3), now)).toBeNull();
    expect(verifyTotp(secret, "12345", now)).toBeNull();
    expect(verifyTotp(secret, "abcdef", now)).toBeNull();
  });

  it("base32 round-trips", () => {
    const b = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255]);
    expect(base32Decode(base32Encode(b))).toEqual(b);
  });
});

describe("input validation", () => {
  it("normalises emails", () => {
    expect(normalizeEmail("  Amaka@Example.COM ")).toBe("amaka@example.com");
    for (const bad of ["", "no-at", "a@b", "a b@c.com", "a@b.c", 42, null]) expect(normalizeEmail(bad)).toBeNull();
  });

  it("accepts Nigerian mobile numbers in common formats only", () => {
    for (const ok of ["08031234567", "0803 123 4567", "+234 803 123 4567", "2348031234567", "8031234567", "0701-234-5678", "09012345678"]) {
      expect(normalizeNigerianPhone(ok)).toMatch(/^\+234[789][01]\d{8}$/);
    }
    for (const bad of ["+447700900123", "0603123456", "080312345", "080312345678", "abc", "", "+1 202 555 0100"]) {
      expect(normalizeNigerianPhone(bad)).toBeNull();
    }
  });

  it("validates health needs strictly", () => {
    expect(parseNeeds({ conditions: ["diabetes"], sensitivities: ["gluten", "lactose"], customAvoid: [" mustard ", "Mustard", "ẹ̀gúsí"] })).toEqual({
      conditions: ["diabetes"],
      sensitivities: ["gluten", "lactose"],
      customAvoid: ["mustard", "ẹ̀gúsí"],
    });
    expect(parseNeeds({ conditions: ["cancer"], sensitivities: [] })).toBeNull();
    expect(parseNeeds({ conditions: [], sensitivities: ["seafood"] })).toBeNull();
    expect(parseNeeds({ conditions: [], sensitivities: [], customAvoid: ["<script>"] })).toBeNull();
    expect(parseNeeds({ conditions: [], sensitivities: [], customAvoid: Array(21).fill("x") })).toBeNull();
    expect(parseNeeds("nope")).toBeNull();
  });

  it("keeps only known product ids from guest history", () => {
    const known = new Set(["noodles", "malt"]);
    expect(parseGuestHistory([{ id: "noodles" }, { id: "evil" }, "malt", { id: "noodles" }, 5], known)).toEqual(["noodles", "malt"]);
    expect(parseGuestHistory("x", known)).toEqual([]);
    expect(parseGuestHistory(Array(500).fill({ id: "malt" }), known)).toEqual(["malt"]);
  });

  it("only redirects to our own paths", () => {
    expect(safeNext("/result/noodles")).toBe("/result/noodles");
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)", "/x\r\nSet-Cookie: a", undefined]) {
      expect(safeNext(bad)).toBe("/home");
    }
  });
});

describe("CSV export", () => {
  it("neutralises spreadsheet formulas and quotes", () => {
    const csv = scansToCsv([{ id: "1", productId: '=HYPERLINK("x")', rulesVersion: null, source: "app", at: new Date("2026-11-16T00:00:00Z") }]);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv.startsWith("id,product_id,product_name,method,rules_version,source,scanned_at\r\n")).toBe(true);
  });
});

describe("CSP with Turnstile", () => {
  it("allows only the Cloudflare challenge frame when enabled", () => {
    expect(buildCsp({ nonce: "n", isDev: false })).toContain("frame-src 'none'");
    const on = buildCsp({ nonce: "n", isDev: false, turnstile: true });
    expect(on).toContain("frame-src https://challenges.cloudflare.com");
    expect(on).not.toContain("unsafe-inline");
  });
});
