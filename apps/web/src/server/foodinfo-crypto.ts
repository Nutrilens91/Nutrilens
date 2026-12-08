/**
 * Foodinfo (hellofoodinfo.com) response decryption. Pure Node crypto, no "server-only" import
 * (scripts/ops/import-foodinfo.ts uses it too).
 *
 * Their API returns `{ encrypted: true, data }`, where `data` is a base64 envelope (format v2):
 *
 *   byte 0        version (0x02)
 *   bytes 1–32    salt (random per response)
 *   bytes 33–48   IV (16 bytes)
 *   bytes 49–64   GCM auth tag (16 bytes)
 *   rest          ciphertext
 *
 * Keys, in two steps:
 *   root    = PBKDF2-HMAC-SHA512(encryptionKey as UTF-8, SHA-256("foodinfo-root-key-salt-v2"),
 *             100,000 iterations, 32 bytes): the same for every reply, so it is cached.
 *   message = HKDF-SHA512(root, envelope salt, info "foodinfo-v2-message-key", 32 bytes).
 * Cipher AES-256-GCM, no AAD.
 *
 * Source: the decryption routine in hellofoodinfo.com's own dashboard code (read 2026-11-30;
 * the docs pages render client-side). The scheme read from the docs on 2026-11-19, a single
 * PBKDF2 over the envelope salt, no longer matches live replies.
 */
import { createCipheriv, createDecipheriv, createHash, hkdfSync, pbkdf2Sync, randomBytes } from "node:crypto";

const VERSION = 0x02;
const SALT = 32;
const IV = 16;
const TAG = 16;
const ITERATIONS = 100_000;
const ROOT_SALT = createHash("sha256").update("foodinfo-root-key-salt-v2").digest();
const MESSAGE_INFO = Buffer.from("foodinfo-v2-message-key", "utf8");
/** Bigger than any product reply; refuse anything larger rather than spend CPU on it. */
const MAX_ENVELOPE = 4_000_000;

const roots = new Map<string, Buffer>();

/** PBKDF2 takes ~100 ms, so derive it once per encryption key. */
function rootKey(encryptionKey: string): Buffer {
  let root = roots.get(encryptionKey);
  if (!root) {
    root = pbkdf2Sync(encryptionKey, ROOT_SALT, ITERATIONS, 32, "sha512");
    roots.set(encryptionKey, root);
  }
  return root;
}

function messageKey(encryptionKey: string, salt: Buffer): Buffer {
  return Buffer.from(hkdfSync("sha512", rootKey(encryptionKey), salt, MESSAGE_INFO, 32));
}

export function decryptFoodinfo(envelopeBase64: string, encryptionKey: string): unknown {
  if (envelopeBase64.length > MAX_ENVELOPE) throw new Error("Foodinfo reply too large");
  const buf = Buffer.from(envelopeBase64, "base64");
  if (buf.length < 1 + SALT + IV + TAG) throw new Error("Foodinfo envelope too short");
  if (buf[0] !== VERSION) throw new Error(`Unsupported Foodinfo envelope version: ${buf[0]}`);
  let o = 1;
  const salt = buf.subarray(o, (o += SALT));
  const iv = buf.subarray(o, (o += IV));
  const tag = buf.subarray(o, (o += TAG));
  const ciphertext = buf.subarray(o);
  const d = createDecipheriv("aes-256-gcm", messageKey(encryptionKey, salt), iv);
  d.setAuthTag(tag);
  const plain = Buffer.concat([d.update(ciphertext), d.final()]);
  return JSON.parse(plain.toString("utf8"));
}

/** The inverse, for tests and the local stand-in only. */
export function encryptFoodinfo(value: unknown, encryptionKey: string): string {
  const salt = randomBytes(SALT);
  const iv = randomBytes(IV);
  const c = createCipheriv("aes-256-gcm", messageKey(encryptionKey, salt), iv);
  const ciphertext = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
  return Buffer.concat([Buffer.from([VERSION]), salt, iv, c.getAuthTag(), ciphertext]).toString("base64");
}
