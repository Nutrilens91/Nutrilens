/**
 * Foodinfo (hellofoodinfo.com) response decryption. Pure Node crypto, no "server-only" import
 * (scripts/ops/import-foodinfo.ts uses it too).
 *
 * Their API returns `{ success, data }`, where `data` is a base64 envelope (format v2):
 *
 *   byte 0        version (0x02)
 *   bytes 1–32    salt (random per response)
 *   bytes 33–48   IV (16 bytes)
 *   bytes 49–64   GCM auth tag (16 bytes)
 *   rest          ciphertext
 *
 * Key = PBKDF2-HMAC-SHA512(encryptionKey, salt, 100,000 iterations, 32 bytes); cipher AES-256-GCM.
 * Source: https://hellofoodinfo.com/docs/authentication (read 2026-11-19).
 */
import { createCipheriv, createDecipheriv, pbkdf2Sync, randomBytes } from "node:crypto";

const VERSION = 0x02;
const SALT = 32;
const IV = 16;
const TAG = 16;
const ITERATIONS = 100_000;
/** Bigger than any product reply; refuse anything larger rather than spend CPU on it. */
const MAX_ENVELOPE = 4_000_000;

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
  const key = pbkdf2Sync(encryptionKey, salt, ITERATIONS, 32, "sha512");
  const d = createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(tag);
  const plain = Buffer.concat([d.update(ciphertext), d.final()]);
  return JSON.parse(plain.toString("utf8"));
}

/** The inverse, for tests and the local stand-in only. */
export function encryptFoodinfo(value: unknown, encryptionKey: string): string {
  const salt = randomBytes(SALT);
  const iv = randomBytes(IV);
  const key = pbkdf2Sync(encryptionKey, salt, ITERATIONS, 32, "sha512");
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
  return Buffer.concat([Buffer.from([VERSION]), salt, iv, c.getAuthTag(), ciphertext]).toString("base64");
}
