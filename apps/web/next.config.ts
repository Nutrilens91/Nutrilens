import type { NextConfig } from "next";

/**
 * Cache Components is deliberately OFF.
 * NutriLens uses a strict per-request-nonce CSP (loophole W7). Nonces need every page
 * rendered at request time, which is incompatible with prerendered static shells.
 * We cache *data* on the server instead of whole pages. Revisit in Phase 3 for the public
 * product pages (options: experimental SRI-hash CSP, or a CDN rule for /p/* only).
 */

const isProd = process.env.NODE_ENV === "production";

/** Static security headers for every response. The CSP is per-request and set in src/proxy.ts. */
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  // Camera only for our own pages (barcode scanner); everything else off.
  { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
  ...(isProd ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" }] : []),
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ["@nutrilens/rules", "@nutrilens/ui", "@nutrilens/db"],
  // PGlite (dev/e2e database) loads WebAssembly from its own package directory.
  serverExternalPackages: ["@electric-sql/pglite", "sharp", "@aws-sdk/client-s3"],
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // The barcode decoder (≈1 MB WebAssembly, only fetched when needed) is downloaded once a week at most.
      { source: "/vendor/:file*", headers: [{ key: "Cache-Control", value: "public, max-age=604800, stale-while-revalidate=86400" }] },
      // Service worker (Phase 7). Not run through the proxy: always revalidated so fixes reach
      // every device on the next visit, and its own CSP (it only fetches from our origin).
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, max-age=0, must-revalidate" },
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'" },
        ],
      },
      // Icons and the manifest change rarely but aren't content-hashed: a day, then revalidate.
      { source: "/icons/:file*", headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }] },
    ];
  },
};

export default nextConfig;
