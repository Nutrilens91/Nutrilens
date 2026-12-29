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

It also gets the Open Food Facts snapshots, all **unverified**: 32 curated popular products and about 730 products Open Food Facts has for Nigeria (tagged Nigeria, barcode prefix 615, or brands sold here), many with missing details. In production, seed them with `DATABASE_URL=… npm run catalogue:seed-popular -w @nutrilens/web` or the admin button below. Refresh the Nigeria snapshot with `npm run catalogue:fetch-nigeria -w @nutrilens/web -- --add` (or `8-refresh-nigeria-products.cmd`, which also adds them to the local database): it keeps the snapshot and adds the foods Open Food Facts has gained that have a real name and enough of the label. It takes about 20 minutes, polite to Open Food Facts' rate limits. Then commit `apps/web/src/server/nigeria-products.json`. Without `--add` the whole snapshot is rebuilt.

### Adding products (staff)

| Where | What |
| --- | --- |
| `npm run catalogue:import-foodinfo -w @nutrilens/web -- --brand Indomie --max 20` | Import from Foodinfo's Nigerian database by `--barcodes`, `--file`, `--search`, `--brand`, `--manufacturer`, `--category` or `--country`, within the monthly budget (`--status` shows what's left; `--probe` checks a new key end to end for 2 requests and 1 lookup). Needs the `FOODINFO_*` settings below, including the licence switch. Imports come in unverified with Foodinfo attribution. |
| `npm run rec:export -w @nutrilens/web -- --judgments` | Write training data for the recommender (`--judgments`, `--events`, `--feature-names`). An events export is personal data: see [docs/recommender.md](docs/recommender.md). |
| `npm run catalogue:recommendation-audit -w @nutrilens/web -- --ranker ml` | The recommendation audit with the recommender service ordering the options: must report 0 problems before `RECOMMENDER` is turned on. |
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
| `DATABASE_URL` | yes | Postgres connection string (e.g. Neon or Supabase; on a serverless host, the provider's pooled connection). Run `npm run db:migrate` on deploy; on Vercel the build does it ([docs/runbooks/go-live-vercel-supabase.md](docs/runbooks/go-live-vercel-supabase.md)). |
| `DATABASE_SSL_CA` | for databases with their own certificate authority (Supabase) | The database's CA certificate as PEM text (line breaks, or a literal `\n` for each). The connection is then encrypted and the server checked against it. Leave `sslmode` out of `DATABASE_URL` when you set this. |
| `DATABASE_POOL_MAX` | no (default 10; 3 on Vercel) | Connections each server process may open. |
| `DIRECT_DATABASE_URL`, `MIGRATE_ON_BUILD` | Vercel only, optional | The Vercel production build runs the migrations first, over `DIRECT_DATABASE_URL` if set (a session connection), else `DATABASE_URL`. `MIGRATE_ON_BUILD=0` skips that. Preview builds never migrate. |
| `CRON_SECRET` | yes on Vercel | 16+ random characters. A scheduler calls `GET /api/cron/jobs` with `Authorization: Bearer <CRON_SECRET>` to run the background jobs (daily clean-up, Foodinfo sync, queued work) on hosts with no long-lived server; Vercel Cron does it daily (`apps/web/vercel.json`). Unset, the route answers 404. |
| `SESSION_SECRET` | yes | 32+ random characters; signs session cookies. |
| `HEALTH_DATA_KEY` | yes (or `HEALTH_DATA_KEYS`) | 32 random bytes, base64 (`openssl rand -base64 32`). Encrypts health profiles, stored results and MFA secrets. **Back it up**: losing it makes stored health data unreadable. |
| `HEALTH_DATA_KEYS` | for key rotation | `k2:<base64>,k1:<base64>`: the first key encrypts, all keys decrypt; `HEALTH_DATA_KEY` counts as `k1`. Then `npm run data:rekey -w @nutrilens/web`. See [docs/runbooks/key-rotation.md](docs/runbooks/key-rotation.md). |
| `APP_URL` | yes | Public base URL for emailed links, e.g. `https://nutrilens.ng` (never taken from the request). |
| `RESEND_API_KEY`, `EMAIL_FROM` | for confirm-by-email sign-up | Email delivery (Resend). Setting the key switches sign-up to confirm-by-email: the form takes the email, a link is sent, and the account is created with the password chosen when the link is opened. Password-reset and notification emails use it too. `EMAIL_FROM` must be an address on a domain verified with Resend, e.g. `NutriLens <no-reply@nutrilens.ng>`; production refuses to start with the key but no `EMAIL_FROM`. |
| `EMAIL_REPLY_TO` | no | Where replies to NutriLens emails go (e.g. a support inbox), since `EMAIL_FROM` is usually a no-reply address. All emails are branded HTML with a plain-text copy (`apps/web/src/server/email-templates.ts`): sign-up confirm, welcome (with a confirm link after direct sign-up), confirm email from the profile page, password reset, password-changed notice, notification copies. |
| `SIMPLE_AUTH` | no | Forces the sign-up mode. Unset: direct sign-up (email + password, signed in at once, email unverified) while there is no `RESEND_API_KEY`, confirm-by-email once there is. `0` forces confirm-by-email (locally the link goes to the dev outbox); `1` forces direct sign-up. |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | recommended (both or neither) | Cloudflare Turnstile bot check on sign-up, password reset, product submissions and phone codes. Without them those forms rely on their rate limits alone, and phone codes are refused in production (each SMS costs money). The site key is read at build time: redeploy after setting it. |
| `TERMII_API_KEY`, `TERMII_SENDER_ID` | for phone sign-in | SMS delivery (Termii). Without it, codes go to the outbox. |
| `SMS_DAILY_CAP` | no (default 500) | Hard daily limit on texts sent, against SMS cost abuse. |
| `TRUST_PROXY` | yes (except on Vercel) | `1` behind your own proxy or CDN (it must append the client address to `X-Forwarded-For`); `0` when clients connect directly (then **every client shares one rate-limit bucket**). On Vercel its own header is used. |
| `TRUST_PROXY_HOPS` | no (default 1) | How many of your proxies append to `X-Forwarded-For` (e.g. `2` for CDN → load balancer). The client IP is taken that many entries from the right; the client-written left part is ignored. |
| `BETA_INVITE_CODES` | no | Closed beta: comma-separated cohort codes (8+ characters). While set, new accounts need a code ([docs/beta-plan.md](docs/beta-plan.md)). Unset for public launch. |
| `STORAGE_DRIVER`, `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | yes (`STORAGE_DRIVER=s3`, `S3_BUCKET`) | Private bucket for submission photos and audit exports (AWS S3, or Cloudflare R2 / Supabase Storage: set `S3_ENDPOINT`, which also switches to path-style addresses). Locally, files go to `UPLOAD_DIR` (default `.data/dev-uploads`). |
| `S3_UPLOAD_ORIGIN` | yes (with `STORAGE_DRIVER=s3`) | The bucket's https origin (e.g. `https://<bucket>.s3.<region>.amazonaws.com`). Browsers upload photos straight to it with presigned URLs, so it's added to the CSP `connect-src`. The bucket needs a CORS rule and a lifecycle rule: [docs/runbooks/photo-uploads.md](docs/runbooks/photo-uploads.md). |
| `UPLOADS_DAILY_LIMIT` | no (default 60) | Photo upload tickets per account per day (one per photo). |
| `ANTHROPIC_API_KEY`, `AI_MODEL` | with any AI feature below | The key every AI feature uses. `AI_MODEL` picks the model for all of them; default `claude-haiku-5-5` ($0.10 / $0.50 per million tokens in / out, about a tenth of a US cent per label photo). `claude-sonnet-5-5` or `claude-opus-5-5` read more carefully at 20–40× the price. |
| `OCR_PROVIDER` | no | `anthropic` reads label photos with Claude: for product submissions, and for **Check from a label photo** (`/scan/label`), where a shopper photographs a pack with no barcode, checks what was read, and gets a result from the same rules (nothing stored; photos deleted after reading). Default `none` (shoppers type the fields). Tests use `fixture`. |
| `LABEL_CHECKS_DAILY_LIMIT` | no (default 20) | Label checks from photos per account per day. |
| `RESULT_EXPLAINER` | no | `anthropic` adds **Explain this result** to result pages: on request, AI writes a plain-language explanation of the verdict and of unfamiliar ingredients from the result's own facts. The verdict always comes from the rules; an explanation with a number not in the data is dropped. Sends the label facts and the result's reasons (which can name a declared health need), never the name, account or rest of the profile; the privacy page says so. Default `none`. Tests use `fixture`. |
| `ADVICE_REVIEW`, `AI_REVIEW_MODEL` | no | With `RESULT_EXPLAINER=anthropic`, the advice written for a person ("What I would do", and the pack guide where the rules give no verdict) is read by a second AI pass, as a strict dietitian, before it is shown: an item that is wrong, doesn't follow, doesn't fit the product or the person, or is unclear is dropped. It can only take away. On by default; `ADVICE_REVIEW=0` turns it off. `AI_REVIEW_MODEL` names another Claude model for the review (default: `AI_MODEL`). Check the live site with `BASE_URL=<site> npm run ai:eval`. |
| `WORD_INTERPRETER` | no | `anthropic` works out what an "anything else to avoid" word means when NutriLens doesn't know it ("arachide" is peanut) and suggests a word it does. Only the bare word is sent: no user, no session, nothing else from the profile; answers are kept by word only. Default `none` (such words are matched as written). The profile form says so when it is on; add it to your privacy policy. |
| `LABEL_READER` | no | `anthropic` translates ingredient lists that aren't in English (label text and product name only; never health data), from the product's admin page or `npm run catalogue:read-labels -w @nutrilens/web`. Default `none`. Staff confirm every reading before a product counts as checked. Add the provider to your privacy policy as for `OCR_PROVIDER`. |
| `JOBS_INLINE` | no (default on) | `0` stops the background job loop in the web server (when a separate worker runs it). |
| `SUBMISSIONS_DAILY_LIMIT` | no (default 10) | Base daily limit for product submissions per account (adjusted by approval record). |
| `OFF_DISABLED` | no | `1` turns off Open Food Facts lookups for unknown barcodes. |
| `LIBRARY_ONLY` | no | `1`: the catalogue is the reviewed library and nothing else. A scan or search never brings a product in from Open Food Facts or Foodinfo, and the daily Foodinfo sync doesn't run; a product the library doesn't hold is sent in by the shopper (`/submit`) and joins after staff review. Staff can still import by hand at `/admin/off`. |
| `OFF_BASE_URL` | no | Open Food Facts API base (default `https://world.openfoodfacts.org`; tests use a local stand-in). |
| `OFF_SEARCH_URL` | no | Open Food Facts name-search service (default `https://search.openfoodfacts.org`; tests use a local stand-in). Used worldwide, with no country filter, when our catalogue has fewer than 5 matches. `OFF_DISABLED=1` turns it off too. |
| `FOODINFO_API_KEY`, `FOODINFO_ENCRYPTION_KEY` | no | Foodinfo (hellofoodinfo.com) API key and response-decryption key, from their dashboard › Settings › Security. Nigerian label, NAFDAC and NOVA data. |
| `FOODINFO_LICENSED` | no | Must be `1` before anything is fetched. Set it only once Foodinfo has confirmed in writing that your plan allows storing its data and showing it to NutriLens users: their terms forbid scraping, bulk download and reselling raw data without a commercial licence. |
| `FOODINFO_LOOKUP` | no | `1` also asks Foodinfo, before Open Food Facts, when a shopper scans a barcode we don't have. Otherwise only `npm run catalogue:import-foodinfo -w @nutrilens/web` imports. |
| `FOODINFO_MONTHLY_LOOKUPS`, `FOODINFO_MONTHLY_REQUESTS` | no (default 100 / 1000, the free tier) | Monthly budget, counted in the database across all processes. Raise to match your plan. |
| `FOODINFO_PER_MINUTE` | no (default 15, the free tier) | Your plan's requests per minute (Explorer 50, Organization 100). The import script spaces its calls to this; a 429 means "busy", not "budget". |
| `FOODINFO_DAILY_SYNC` | no (default on when Foodinfo is set up and licensed) | Once a day the server fetches one page of Foodinfo's list (100 products, in turn): new products are added unverified, and Foodinfo products nobody has edited or reviewed are brought in line with Foodinfo's current data (label, vitamins and minerals, ingredients, pack picture). One request a day, no lookups. `0` turns it off. `npm run catalogue:import-foodinfo -w @nutrilens/web -- --sync` runs a batch by hand. |
| `RECOMMENDER`, `RECOMMENDER_URL`, `RECOMMENDER_SECRET`, `RECOMMENDER_TIMEOUT_MS`, `RECOMMENDER_MIN_SIMILARITY` | no (default `rules`) | How options are ordered: `rules` (the published rules alone), `ml` (the recommender service in `services/recommender` reorders what the rules allowed) or `ab` (half of signed-in people each). With `ml` or `ab` the URL (https) and a 32+ character secret are required in production. The rules engine always decides what may be offered, and any service failure falls back to the rule order. See [docs/recommender.md](docs/recommender.md). |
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
