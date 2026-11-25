/**
 * Cryptographic primitives. Node's built-in crypto only — no custom algorithms.
 * Pure functions (keys passed in) so they can be unit-tested.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";

// ---------- Passwords (scrypt, memory-hard) ----------

const SCRYPT = { N: 2 ** 15, r: 8, p: 1, keylen: 64, maxmem: 96 * 1024 * 1024 };

function scrypt(password: string, salt: Buffer, N: number, r: number, p: number, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scryptCb(password.normalize("NFKC"), salt, keylen, { N, r, p, maxmem: SCRYPT.maxmem }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, SCRYPT.N, SCRYPT.r, SCRYPT.p, SCRYPT.keylen);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, saltB64, keyB64] = parts as [string, string, string, string, string, string];
  const expected = Buffer.from(keyB64, "base64");
  const key = await scrypt(password, Buffer.from(saltB64, "base64"), Number(n), Number(r), Number(p), expected.length);
  return key.length === expected.length && timingSafeEqual(key, expected);
}

/** A hash to verify against when the account doesn't exist, so timing doesn't reveal it (W11). */
let dummyHash: Promise<string> | null = null;
export function dummyPasswordHash(): Promise<string> {
  return (dummyHash ??= hashPassword("not-a-real-password-" + randomBytes(8).toString("hex")));
}

const COMMON = new Set([
  "password", "password1", "password123", "1234567890", "12345678910", "qwertyuiop", "iloveyou12", "nigeria123",
  "letmein123", "welcome123", "abc1234567", "0123456789", "naija12345", "nutrilens1",
]);

/** Returns an error message, or null if acceptable. Length beats complexity rules (NIST 800-63B). */
export function passwordProblem(pw: string): string | null {
  if (pw.length < 10) return "Use at least 10 characters.";
  if (pw.length > 128) return "Use at most 128 characters.";
  if (COMMON.has(pw.toLowerCase())) return "That password is too common. Choose another.";
  if (/^(.)\1+$/.test(pw)) return "That password is too easy to guess.";
  return null;
}

// ---------- Tokens and codes ----------

/** URL-safe random token (256 bits). */
export function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

/** 6-digit numeric code without modulo bias. */
export function randomCode(): string {
  for (;;) {
    const n = randomBytes(4).readUInt32BE(0);
    if (n < 4_294_000_000) return String(n % 1_000_000).padStart(6, "0");
  }
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

// ---------- Field encryption (AES-256-GCM) ----------

/**
 * Keys for field encryption, by id (finding F-04, docs/runbooks/key-rotation.md). The first
 * key writes; every key reads. "k1" is the original HEALTH_DATA_KEY, which wrote the `v1`
 * format (no key id).
 */
export interface Keyring {
  current: string;
  keys: ReadonlyMap<string, Buffer>;
}

export const LEGACY_KEY_ID = "k1";
const KEY_ID_RE = /^[a-z0-9]{1,16}$/;

/**
 * `HEALTH_DATA_KEYS="k2:<base64>,k1:<base64>"` (current first) and/or `HEALTH_DATA_KEY`
 * (read as k1). Throws a message naming the problem, never the key.
 */
export function parseKeyring(keysVar: string | undefined, legacyKey: string | undefined): Keyring {
  const keys = new Map<string, Buffer>();
  let current: string | null = null;
  for (const entry of (keysVar ?? "").split(",").map((e) => e.trim()).filter(Boolean)) {
    const i = entry.indexOf(":");
    const id = i > 0 ? entry.slice(0, i) : "";
    if (!KEY_ID_RE.test(id)) throw new Error("HEALTH_DATA_KEYS: each entry must be <id>:<base64 key>, id a-z0-9");
    if (keys.has(id)) throw new Error(`HEALTH_DATA_KEYS: key id ${id} appears twice`);
    const key = Buffer.from(entry.slice(i + 1), "base64");
    if (key.length !== 32) throw new Error(`HEALTH_DATA_KEYS: key ${id} is not 32 bytes`);
    keys.set(id, key);
    current ??= id;
  }
  if (legacyKey) {
    const key = Buffer.from(legacyKey, "base64");
    if (key.length !== 32) throw new Error("HEALTH_DATA_KEY is not 32 bytes");
    const listed = keys.get(LEGACY_KEY_ID);
    if (listed && !listed.equals(key)) throw new Error("HEALTH_DATA_KEY differs from k1 in HEALTH_DATA_KEYS");
    keys.set(LEGACY_KEY_ID, key);
    current ??= LEGACY_KEY_ID;
  }
  if (!current) throw new Error("No health data key configured (HEALTH_DATA_KEYS or HEALTH_DATA_KEY)");
  return { current, keys };
}

/** A single base64 key (tests, old callers) is a keyring of just k1. */
function ringOf(k: string | Keyring): Keyring {
  return typeof k === "string" ? { current: LEGACY_KEY_ID, keys: new Map([[LEGACY_KEY_ID, Buffer.from(k, "base64")]]) } : k;
}

/** The key id a stored value was written with, or null if it isn't one of ours. */
export function keyIdOf(payload: string): string | null {
  const parts = payload.split(":");
  if (parts[0] === "v1" && parts.length === 4) return LEGACY_KEY_ID;
  if (parts[0] === "v2" && parts.length === 5 && KEY_ID_RE.test(parts[1]!)) return parts[1]!;
  return null;
}

/**
 * `aad` binds the ciphertext to its owner (e.g. the user id), so a ciphertext copied onto
 * another user's row fails to decrypt.
 * Format: `v1:<iv>:<tag>:<ct>` for k1 (unchanged, so older deployments can still read it),
 * `v2:<key id>:<iv>:<tag>:<ct>` for any other key.
 */
export function encrypt(plaintext: string, key: string | Keyring, aad: string): string {
  const ring = ringOf(key);
  const k = ring.keys.get(ring.current);
  if (!k || k.length !== 32) throw new Error("Current health data key is missing");
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", k, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  const body = [iv.toString("base64"), c.getAuthTag().toString("base64"), ct.toString("base64")];
  return (ring.current === LEGACY_KEY_ID ? ["v1", ...body] : ["v2", ring.current, ...body]).join(":");
}

export function decrypt(payload: string, key: string | Keyring, aad: string): string {
  const ring = ringOf(key);
  const id = keyIdOf(payload);
  if (!id) throw new Error("Unsupported ciphertext");
  const k = ring.keys.get(id);
  if (!k) throw new Error(`Health data key ${id} is not in the keyring`);
  const [ivB64, tagB64, ctB64] = payload.split(":").slice(payload.startsWith("v1:") ? 1 : 2) as [string, string, string];
  // Full-length tags only: Node otherwise accepts a 4-byte tag, which is cheap to forge.
  const tag = Buffer.from(tagB64, "base64");
  if (tag.length !== 16) throw new Error("Unsupported ciphertext");
  const d = createDecipheriv("aes-256-gcm", k, Buffer.from(ivB64, "base64"), { authTagLength: 16 });
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(tag);
  return Buffer.concat([d.update(Buffer.from(ctB64, "base64")), d.final()]).toString("utf8");
}

/** Re-encrypts with the current key if needed. Returns null when it is already current. */
export function reencrypt(payload: string, ring: Keyring, aad: string): string | null {
  const id = keyIdOf(payload);
  if (id === ring.current) return null;
  return encrypt(decrypt(payload, ring, aad), ring, aad);
}

// ---------- TOTP (RFC 6238) for admin two-factor ----------

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function newTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function totpAt(secretB32: string, step: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", base32Decode(secretB32)).update(msg).digest();
  const off = h[h.length - 1]! & 15;
  const bin = ((h[off]! & 0x7f) << 24) | (h[off + 1]! << 16) | (h[off + 2]! << 8) | h[off + 3]!;
  return String(bin % 1_000_000).padStart(6, "0");
}

/** Returns the matched time step (for replay protection), or null. Allows ±1 step of clock drift. */
export function verifyTotp(secretB32: string, code: string, nowMs: number): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const step = Math.floor(nowMs / 1000 / 30);
  for (const s of [step, step - 1, step + 1]) {
    const expected = Buffer.from(totpAt(secretB32, s));
    if (timingSafeEqual(expected, Buffer.from(code))) return s;
  }
  return null;
}

export function otpauthUri(secretB32: string, account: string): string {
  const label = encodeURIComponent(`NutriLens:${account}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=NutriLens&algorithm=SHA1&digits=6&period=30`;
}
