# 0002: Public product pages stay dynamic (no CDN cache) for now

Date: 2026-11-16 · Status: accepted (revisit at the Phase 8 load test)

## Context

[Decision 0001](0001-dynamic-rendering-with-nonce-csp.md) left open whether `/p/*` should be cached by a CDN. Every page carries a per-request CSP nonce, so a cached page would need a different CSP (hash-based) or a nonce-free variant.

## Decision

Keep `/p/*` rendered per request.

- **Fast enough:** Lighthouse mobile shows the largest content in about 0.93 s, and the page makes one indexed database query.
- **Fresh:** a reviewer's change (allergen, recall) shows up on the next request. A CDN cache would need purging on every catalogue publish.
- **One security model:** every page keeps the same nonce CSP. A second, hash-based CSP for cached pages would be easy to get wrong.

## Revisit when

- The Phase 8 load test shows the product pages are the bottleneck, or
- search-engine traffic grows beyond what the database comfortably serves.

The likely option then: an `s-maxage` of a few minutes for `/p/*` only, a hash-based CSP for that route, and a purge on publish.
