/**
 * Content-Security-Policy builder (loophole W7). Pure function so it can be unit-tested.
 * Add origins here only, never inline in components.
 */

export interface CspOptions {
  nonce: string;
  isDev: boolean;
  /** Extra image origins (e.g. Open Food Facts images, our photo storage) — added in Phase 3/5. */
  imgOrigins?: readonly string[];
  /** Extra fetch/XHR origins (e.g. error-monitoring ingest). */
  connectOrigins?: readonly string[];
  /** Allow the Cloudflare Turnstile iframe (sign-up, password reset, phone code). */
  turnstile?: boolean;
}

export function buildCsp({ nonce, isDev, imgOrigins = [], connectOrigins = [], turnstile = false }: CspOptions): string {
  const cf = "https://challenges.cloudflare.com";
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    // 'strict-dynamic' lets nonce'd Next.js chunks load their own chunks; 'wasm-unsafe-eval'
    // is for the barcode decoder (Phase 3). 'unsafe-eval' only in dev (React debugging).
    "script-src": ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", "'wasm-unsafe-eval'", ...(isDev ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", isDev ? "'unsafe-inline'" : `'nonce-${nonce}'`],
    "img-src": ["'self'", "blob:", "data:", ...imgOrigins],
    "font-src": ["'self'"],
    "connect-src": ["'self'", ...connectOrigins, ...(turnstile ? [cf] : []), ...(isDev ? ["ws:"] : [])],
    "media-src": ["'self'", "blob:"],
    "worker-src": ["'self'", "blob:"],
    "manifest-src": ["'self'"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
    "frame-src": turnstile ? [cf] : ["'none'"],
  };
  const parts = Object.entries(directives).map(([k, v]) => `${k} ${v.join(" ")}`);
  if (!isDev) parts.push("upgrade-insecure-requests");
  return parts.join("; ");
}

/** 128-bit random nonce, base64. */
export function makeNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
