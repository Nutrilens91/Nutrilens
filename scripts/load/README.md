# Load tests (k6)

Feeds the launch gate **"Load test passed on staging"** (`load_test`, repeat every 60 days).
[k6](https://k6.io/docs/get-started/installation/) is a standalone binary, not an npm dependency.

> **Staging only. Never run these against production.** Every script refuses to start unless
> `PRODUCTION_HOST` is set, and refuses if `BASE_URL` contains it. The signed-in script creates
> real scan rows.

## Before a run

On the staging server:
- `OFF_DISABLED=1`, so lookups don't send load to Open Food Facts.
- Production-like data: at least a few hundred verified products.
- `TRUST_PROXY` set correctly for the host (see finding F-02), otherwise every request shares
  one rate-limit bucket and the test measures the limiter, not the app.
- Two or more onboarded load-test accounts with health needs set. Sign in with each in a
  browser and copy the session cookie value (`__Host-nl_session`).

## Scripts

| Script | What it measures | Load profile | Thresholds (server-side) |
| --- | --- | --- | --- |
| `product-page.js` | Public product page `/p/<id>` | ramp to 30 req/s, hold 5 min | p95 < 600 ms, p99 < 1.5 s |
| `lookup.js` | Guest barcode lookup `/browse/scan?barcode=`: found (redirect) and not found | 1 hit/s + 0.5 miss/s for 5 min | p95 < 500 ms each |
| `search.js` | Search `/browse?q=` (exact, partial, misspelt, no result) | ramp to 20 req/s, hold 5 min | p95 < 800 ms, p99 < 2 s |
| `scan-flow.js` | Signed-in: home → `POST /api/scans` (assess + encrypt + store) → result | 20 shoppers, think time 3–7 s | assess p95 < 1.2 s, p99 < 2.5 s; result and home p95 < 700 ms |

All scripts also require: failed requests < 1% and checks > 99%.

### Why these numbers

The plan's target is **a result in under 2 s on throttled 3G** (P4) and LCP under 2.5 s (W13).
Lighthouse's mobile 3G profile adds roughly 150 ms round-trip latency and limits bandwidth, so a
page needs about 2 to 3 round trips plus the transfer before anything renders. That leaves about
**1.2 s of server time** at the 95th percentile for the heaviest step (assessing and storing a
result), and less for pages that only read. The client side is covered by Lighthouse
(`apps/web/lighthouserc.json`).

### Rate limits

Lookups are limited to **120 per minute per IP**. From one load generator, keep the lookup
arrival rate under 2 per second (as `lookup.js` does), or spread the run across several machines.
A rate-limited lookup is counted in `lookup_rate_limited` and is not a failure: it means the
limiter worked. If that counter is high, lower the rate.

## Running

```sh
export BASE_URL=https://staging.example.ng      # your staging host
export PRODUCTION_HOST=nutrilens.ng              # refused if BASE_URL contains it

k6 run -e PRODUCT_IDS=noodles,biscuits,malt scripts/load/product-page.js
k6 run -e HIT_BARCODES=5012345678900,6151100000012 scripts/load/lookup.js
k6 run scripts/load/search.js
k6 run -e SESSION_COOKIES="<cookie1>,<cookie2>" -e PRODUCT_IDS=noodles,biscuits scripts/load/scan-flow.js
```

Save each summary: `k6 run --summary-export=product-page.json …`.
Session cookies are credentials: don't commit them or paste them into tickets. Sign the test
accounts out everywhere after the run.

## Sign-off

The gate is met when all four scripts pass their thresholds in one session against staging. On
`/admin/launch` → **Load test passed on staging** → sign off, with the date, staging build, and
the p95 figures from each summary as the note. Clean up afterwards: delete the load-test accounts'
scans (delete the accounts, or their history).
