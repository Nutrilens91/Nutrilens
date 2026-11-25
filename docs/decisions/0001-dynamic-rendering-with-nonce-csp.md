# 0001 — Dynamic rendering with a nonce CSP (Cache Components off)

Date: 2026-11-16 · Status: accepted (revisit in Phase 3)

## Decision

Every page is rendered at request time with a fresh Content-Security-Policy nonce. `cacheComponents` is turned off in `next.config.ts`. Data is cached on the server instead of whole pages.

## Why

- NutriLens handles health data. A strict CSP (no `'unsafe-inline'`) is the strongest guard against script injection from user-submitted product text (loophole W7).
- In Next.js 16.4, nonces are only applied during request-time rendering. Prerendered static shells (Cache Components / Partial Prerendering) can't carry a per-request nonce, so the two can't be combined (see `node_modules/next/dist/docs/01-app/02-guides/content-security-policy.md`).
- Side benefit: with everything dynamic, Next.js sends `private, no-store` by default, which reinforces the fail-closed cache policy (W1).

## Cost

- No CDN caching of HTML: every request does a server render. At Phase 1 scale this is negligible.
- Public product pages (`/p/*`) are the pages that would most benefit from CDN caching (search traffic).

## Revisit in Phase 3

Options for `/p/*` only, once real traffic exists:

1. Next.js experimental SRI (hash-based CSP), which allows static pages. Check that it covers Next's inline scripts in the version in use.
2. A CDN rule caching `/p/*` HTML for a few minutes. Acceptable only because those pages never read the session (enforced by ESLint and the W2 test), but it means the cached nonce is shared, which weakens CSP for those pages.
3. Keep dynamic rendering and cache only the product *data* (`unstable_cache` with a product tag), which keeps the strict CSP and still removes most of the per-request cost.

Whatever is chosen, the W1/W2 end-to-end tests must keep passing.
