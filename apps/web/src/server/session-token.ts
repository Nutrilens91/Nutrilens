/**
 * Signed session tokens (HMAC-SHA-256 over Web Crypto; runs on Node and edge runtimes).
 *
 * Token format: base64url(payload JSON) "." base64url(signature)
 * The payload holds only the user id, an issue time and an expiry: never health data.
 *
 * Phase 2 replaces the demo sign-in with real accounts; this format stays.
 */

export interface SessionPayload {
  /** User id (uuid in production). */
  sub: string;
  /** Issued at, epoch seconds. */
  iat: number;
  /** Expires at, epoch seconds. */
  exp: number;
}

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function key(secret: string): Promise<CryptoKey> {
  if (secret.length < 32) throw new Error("SESSION_SECRET must be at least 32 characters");
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function signSession(payload: SessionPayload, secret: string): Promise<string> {
  const body = b64url(enc.encode(JSON.stringify(payload)));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await key(secret), enc.encode(body)));
  return `${body}.${b64url(sig)}`;
}

/** Returns the payload if the signature is valid and the token is unexpired; otherwise null. */
export async function verifySession(token: string | undefined, secret: string, nowSec: number): Promise<SessionPayload | null> {
  if (!token || token.length > 1024) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts as [string, string];
  let ok = false;
  try {
    // crypto.subtle.verify is constant-time with respect to the signature.
    ok = await crypto.subtle.verify("HMAC", await key(secret), fromB64url(sig) as BufferSource, enc.encode(body));
  } catch {
    return null;
  }
  if (!ok) return null;
  try {
    const p = JSON.parse(new TextDecoder().decode(fromB64url(body))) as Partial<SessionPayload>;
    if (typeof p.sub !== "string" || typeof p.exp !== "number" || typeof p.iat !== "number") return null;
    if (p.exp <= nowSec || p.iat > nowSec + 60) return null;
    return { sub: p.sub, iat: p.iat, exp: p.exp };
  } catch {
    return null;
  }
}
