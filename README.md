# NutriLens

A mobile-first web app for shoppers in Nigeria: scan or search a packaged food and see how it fits your health needs, with verified better options. Product information, not medical advice.

Plan: [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md).

**Status:** Phases 1–7 are built and tested, and the engineering part of Phase 8 (launch gates, analytics, security sweep, runbooks, compliance drafts) is in place. Launch now waits on people: the external penetration test, dietitian and legal sign-offs, NDPC steps, a restore drill, a staging load test and the closed beta. Track them on `/admin/launch` or with `npm run launch:check -w @nutrilens/web`. See [docs/phase-1.md](docs/phase-1.md), [docs/phase-2.md](docs/phase-2.md), [docs/phase-3-4.md](docs/phase-3-4.md), [docs/phase-5.md](docs/phase-5.md) and [docs/phase-6-8.md](docs/phase-6-8.md).

## Layout

```
apps/web          Next.js 16 app: shopper app, public product pages, /admin
packages/rules    Assessment engine: bands, scores, allergens, alternatives (pure TS, fully tested)
packages/db       Postgres schema, migrations (row-level security, append-only audit log), client
packages/ui       Design tokens from the prototype
docs/             Decisions and phase notes
```

## Getting started (local)

Requires Node 24 (see `.nvmrc`). No database server needed locally: an embedded Postgres (PGlite) is created in `apps/web/.data/dev` on first use.

```bash
npm install
npm run dev                      # http://localhost:3000
```

Create an account at `/sign-up`. With no email provider configured, messages go to the **dev outbox**: open http://localhost:3000/dev/outbox and click the link. The outbox doesn't exist in production builds.

The local database is seeded with the prototype's 6 demo products (never in production). To try scanning without a pack, type one of their barcodes at `/scan` (or `/browse/scan` as a guest):

| Barcode | Product |
| --- | --- |
| 2000000000015 | Chicken Instant Noodles |
| 2000000000039 | Wholewheat Veg Noodles |
| 2000000000046 | Classic Malt Drink |

Other barcodes are looked up in Open Food Facts (needs internet; set `OFF_DISABLED=1` to stop that). The camera needs `https` or `localhost`.

It also gets the Open Food Facts snapshots, all **unverified**: 32 curated popular products and about 616 products Open Food Facts has for Nigeria (tagged Nigeria, barcode prefix 615, or brands sold here), many with missing details. In production, seed them with `DATABASE_URL=… npm run catalogue:seed-popular -w @nutrilens/web` or the admin button below. Refresh the Nigeria snapshot with `npm run catalogue:fetch-nigeria -w @nutrilens/web` (about 15 minutes, polite to Open Food Facts' rate limits), then commit `apps/web/src/server/nigeria-products.json`.

### Adding products (staff)

| Where | What |
| --- | --- |
| `npm run catalogue:import-foodinfo -w @nutrilens/web -- --brand Indomie --max 20` | Import from Foodinfo's Nigerian database by `--barcodes`, `--file`, `--search`, `--brand`, `--manufacturer`, `--category` or `--country`, within the monthly budget (`--status` shows what's left). Needs the `FOODINFO_*` settings below, including the licence switch. Imports come in unverified with Foodinfo attribution. |
| `/admin/off` | Search Open Food Facts (any country) and import a result, import up to 50 barcodes at once, and (admins) seed whatever snapshot products are missing. Imports come in unverified. |
| `/admin/products/new` | A product Open Food Facts doesn't have, typed from the pack. |
| `/admin/import` | CSV of up to 500 products. |
| `/admin/products/<id>` | Complete an imported product (category, ingredients, nutrition) and mark it verified. A second reviewer approves (or the admin, with a reason, when `REQUIRE_SECOND_REVIEW=0`). Staff reach it from any product page or scan result: **Edit in admin**, **Mark as checked against pack**. |
| `/admin/verify` | Verification queue: unchecked products, most looked-up first, with label photos: Verify, Fix, Reject. Also the pack-check queue for products with no ingredient list. |
| `/admin/pending` | Changes waiting for approval, with the diff, author and age. |
| `/admin/removed` | Products taken out of the catalogue, with Restore (admins). |

To make yourself an admin (the reviewer dashboard and catalogue editor at `/admin` need two-step verification). Full steps, QA accounts and solo publishing: [docs/runbooks/admin-access.md](docs/runbooks/admin-access.md).

```bash
npm run db:set-role -- you@example.com admin   # stop `npm run dev` first (PGlite: one process at a time); uses apps/web/.data/dev unless DATABASE_DIR or DATABASE_URL is set
```

The command line is only needed for the first admin. After that, admins manage accounts at **`/admin/users`**: search by email, phone or id; make someone a reviewer or admin (with a reason, audited); remove a staff role (releases their claimed reviews and signs them out); stop an account submitting products; reset two-step verification for a lost phone; sign an account out everywhere. Nobody can change their own role, and there is always at least one admin.

## Checks

```bash
npm run check        # lint + typecheck + unit tests (all workspaces)
npm run build        # production build
npm run test:e2e     # end-to-end tests against the production build (needs: npx playwright install chromium)
```

CI (`.github/workflows/ci.yml`) runs all of these plus a Lighthouse budget on every pull request.

## Environment variables

Production refuses to start if any **required** value is missing.

| Name | Required in production | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | yes | Postgres connection string (e.g. Neon or Supabase). Run `npm run db:migrate` on deploy. |
| `SESSION_SECRET` | yes | 32+ random characters; signs session cookies. |
| `HEALTH_DATA_KEY` | yes (or `HEALTH_DATA_KEYS`) | 32 random bytes, base64 (`openssl rand -base64 32`). Encrypts health profiles, stored results and MFA secrets. **Back it up**: losing it makes stored health data unreadable. |
| `HEALTH_DATA_KEYS` | for key rotation | `k2:<base64>,k1:<base64>`: the first key encrypts, all keys decrypt; `HEALTH_DATA_KEY` counts as `k1`. Then `npm run data:rekey -w @nutrilens/web`. See [docs/runbooks/key-rotation.md](docs/runbooks/key-rotation.md). |
| `APP_URL` | yes | Public base URL for emailed links, e.g. `https://nutrilens.ng` (never taken from the request). |
| `SIMPLE_AUTH` | no (default on) | Temporary direct sign-up: email + password, account created and signed in at once, no CAPTCHA or emailed link. While it's on, production doesn't require the Resend and Turnstile keys. Set `SIMPLE_AUTH=0` once they're configured to switch to the confirm-by-email flow. |
| `RESEND_API_KEY`, `EMAIL_FROM` | yes (when `SIMPLE_AUTH=0`) | Email delivery (Resend). |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | yes (when `SIMPLE_AUTH=0`) | Cloudflare Turnstile bot check on sign-up, password reset and phone codes. |
| `TERMII_API_KEY`, `TERMII_SENDER_ID` | for phone sign-in | SMS delivery (Termii). Without it, codes go to the outbox. |
| `SMS_DAILY_CAP` | no (default 500) | Hard daily limit on texts sent, against SMS cost abuse. |
| `TRUST_PROXY` | yes (except on Vercel) | `1` behind your own proxy or CDN (it must append the client address to `X-Forwarded-For`); `0` when clients connect directly (then **every client shares one rate-limit bucket**). On Vercel its own header is used. |
| `TRUST_PROXY_HOPS` | no (default 1) | How many of your proxies append to `X-Forwarded-For` (e.g. `2` for CDN → load balancer). The client IP is taken that many entries from the right; the client-written left part is ignored. |
| `BETA_INVITE_CODES` | no | Closed beta: comma-separated cohort codes (8+ characters). While set, new accounts need a code ([docs/beta-plan.md](docs/beta-plan.md)). Unset for public launch. |
| `STORAGE_DRIVER`, `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | yes (`STORAGE_DRIVER=s3`, `S3_BUCKET`) | Private bucket for submission photos and audit exports (AWS S3 or Cloudflare R2: set `S3_ENDPOINT`). Locally, files go to `UPLOAD_DIR` (default `.data/dev-uploads`). |
| `S3_UPLOAD_ORIGIN` | yes (with `STORAGE_DRIVER=s3`) | The bucket's https origin (e.g. `https://<bucket>.s3.<region>.amazonaws.com`). Browsers upload photos straight to it with presigned URLs, so it's added to the CSP `connect-src`. The bucket needs a CORS rule and a lifecycle rule: [docs/runbooks/photo-uploads.md](docs/runbooks/photo-uploads.md). |
| `UPLOADS_DAILY_LIMIT` | no (default 60) | Photo upload tickets per account per day (one per photo). |
| `OCR_PROVIDER`, `ANTHROPIC_API_KEY` | no | `anthropic` reads label photos with Claude; default `none` (shoppers type the fields). Tests use `fixture`. |
| `WORD_INTERPRETER` | no | `anthropic` works out what an "anything else to avoid" word means when NutriLens doesn't know it ("arachide" is peanut) and suggests a word it does. Only the bare word is sent: no user, no session, nothing else from the profile; answers are kept by word only. Default `none` (such words are matched as written). The profile form says so when it is on; add it to your privacy policy. |
| `LABEL_READER` | no | `anthropic` translates ingredient lists that aren't in English (label text and product name only; never health data), from the product's admin page or `npm run catalogue:read-labels -w @nutrilens/web`. Default `none`. Staff confirm every reading before a product counts as checked. Add the provider to your privacy policy as for `OCR_PROVIDER`. |
| `JOBS_INLINE` | no (default on) | `0` stops the background job loop in the web server (when a separate worker runs it). |
| `SUBMISSIONS_DAILY_LIMIT` | no (default 10) | Base daily limit for product submissions per account (adjusted by approval record). |
| `OFF_DISABLED` | no | `1` turns off Open Food Facts lookups for unknown barcodes. |
| `OFF_BASE_URL` | no | Open Food Facts API base (default `https://world.openfoodfacts.org`; tests use a local stand-in). |
| `OFF_SEARCH_URL` | no | Open Food Facts name-search service (default `https://search.openfoodfacts.org`; tests use a local stand-in). Used worldwide, with no country filter, when our catalogue has fewer than 5 matches. `OFF_DISABLED=1` turns it off too. |
| `FOODINFO_API_KEY`, `FOODINFO_ENCRYPTION_KEY` | no | Foodinfo (hellofoodinfo.com) API key and response-decryption key, from their dashboard › Settings › Security. Nigerian label, NAFDAC and NOVA data. |
| `FOODINFO_LICENSED` | no | Must be `1` before anything is fetched. Set it only once Foodinfo has confirmed in writing that your plan allows storing its data and showing it to NutriLens users: their terms forbid scraping, bulk download and reselling raw data without a commercial licence. |
| `FOODINFO_LOOKUP` | no | `1` also asks Foodinfo, before Open Food Facts, when a shopper scans a barcode we don't have. Otherwise only `npm run catalogue:import-foodinfo -w @nutrilens/web` imports. |
| `FOODINFO_MONTHLY_LOOKUPS`, `FOODINFO_MONTHLY_REQUESTS` | no (default 100 / 1000, the free tier) | Monthly budget, counted in the database across all processes. Raise to match your plan. |
| `FOODINFO_BASE_URL` | no | Default `https://api.hellofoodinfo.com/v1`. |
| `REQUIRE_SECOND_REVIEW` | no (default on) | The four-eyes rule for safety-relevant catalogue changes. `0` for a one-person team: an admin may then approve their own change with a reason, recorded in the audit log and shown as "Self-approved". Turn it back on once there is a second reviewer. |
| `DATABASE_DIR` | dev only | PGlite data directory when `DATABASE_URL` is unset (default `.data/dev`; the `db:*` scripts default to `apps/web/.data/dev`). |
| `NUTRILENS_E2E`, `OUTBOX_FILE`, `NUTRILENS_INSECURE_COOKIE`, `NUTRILENS_E2E_ADMIN_EMAIL` | tests only | Set by `playwright.config.ts`. The e2e flag is ignored unless `APP_URL` is a loopback address. |

## Security guard-rails (enforced by ESLint and tests)

- Personal routes (`src/app/(private)`, `src/app/api`) can't use caching APIs; every non-public path is sent `Cache-Control: private, no-store` (fail closed).
- Public routes (`src/app/(public)`) can't read cookies or the session.
- Pages and components can't import the database; user data goes through `src/server/dal.ts`. That layer scopes every query to the session user and runs personal-data queries under Postgres row-level security.
- No inline styles or raw HTML (strict nonce CSP). The one JSON-LD exception escapes `<`, `>` and `&`.
- State-changing routes require a same-origin `Origin` header. JSON endpoints also require `Content-Type: application/json`.
- Catalogue versions are immutable and four-eyes approval is enforced by a database trigger as well as the app.
- Photo uploads never pass through the app: the browser uploads to a private quarantine area with a signed, single-use ticket; the server re-checks and re-encodes each photo before keeping it. Routes that take photos accept only small url-encoded forms (no multipart).
- The barcode decoder (WebAssembly) is copied into `public/vendor/` on `dev`/`build` and served from our own origin; no CDN.
