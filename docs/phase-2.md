# Phase 2 — Accounts and health profiles: done

Completed 2026-11-16. Plan reference: [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md) §6, row P2.

## Exit criteria

| Criterion | Result |
| --- | --- |
| Sign up with valid consent, set needs, see personal results | **Pass**: browser journey on phone and desktop (`e2e/shell.spec.ts`) |
| Export and delete data | **Pass**: JSON and CSV export, delete health data, withdraw consent, delete account (`e2e/accounts.spec.ts`) |
| Guest history merges on sign-up | **Pass**: browser journey (guest views a product, signs up, it appears as "viewed as guest") |
| All Phase 1 security tests still pass | **Pass**: rewritten to use real accounts (`e2e/security.spec.ts`) |
| New tests for auth, rate limits, roles and row-level security | **Pass**: see below |

**Totals:** 109 unit tests (rules 63, web 37, db 9) and 25 end-to-end tests, all passing. Lighthouse (mobile): performance 100, accessibility 100, best practices 100, 144 KB of JavaScript.

## Decisions taken (as recommended)

| Decision | What was built | What you still need to do |
| --- | --- | --- |
| Hosting and database | Postgres via `DATABASE_URL` (Neon or Supabase); embedded PGlite for local and tests | Create the database in the region closest to Nigeria that the provider offers, set `DATABASE_URL`, run `npm run db:migrate`; document cross-border transfer safeguards for the DPIA |
| Auth | Our own account flows on the Phase 1 session cookie, now backed by a sessions table (see deviation below) | — |
| Email | Resend adapter; dev outbox otherwise | Create a Resend account, verify the sending domain, set `RESEND_API_KEY` and `EMAIL_FROM` |
| SMS | Termii adapter (Nigerian provider) with a daily spending cap; dev outbox otherwise | Create a Termii account, register a sender ID, set `TERMII_API_KEY` |
| Bot protection | Cloudflare Turnstile on sign-up, password reset and phone code requests | Create a Turnstile widget, set both keys |

Production refuses to start without the database, email and Turnstile keys.

## Deviation: own auth flows instead of Auth.js / Supabase Auth

My recommendation was to keep our session cookie and use Auth.js or Supabase Auth for the flows. In practice, both would replace the session layer Phase 1 already built and tested: Auth.js manages its own sessions, and its password support is deliberately minimal. So the flows are built directly on audited primitives:
- Node's scrypt for passwords.
- SHA-256-hashed single-use tokens.
- RFC 6238 two-factor codes, checked against the official test vectors.

Every flow has an end-to-end test. Revisit if you later want social sign-in (Google), which is where Auth.js would earn its place.

## What was built

**Database (`packages/db`)**
- Tables: users, sessions, auth_tokens, consents, health_profiles, scans, rate_limits, audit_log, outbox.
- **Row-level security** on consents, health_profiles and scans. Personal queries run as a restricted role scoped to the session user, so even a buggy query can't see another person's rows (tested).
- **Append-only audit log**: update, delete and truncate are refused by a trigger, even for the table owner (tested).
- Migrations run automatically in dev/tests and explicitly in production (`npm run db:migrate`). CLI: `db:set-role`.

**Accounts (F2)**
- **Email + password:**
  - Sign-up never reveals whether an email exists.
  - The account is created only when the emailed link is confirmed.
  - The password travels with that specific link, so pre-registering someone's email can't set their password (tested).
- **Confirm page:** the link opens a page with a button, so email scanners that pre-open links can't use up the token.
- **Sign-in:** generic error, constant-time check against a dummy hash when the account doesn't exist, and rate limits per IP and per email.
- **Password reset:** 1-hour single-use link, and every other session is signed out.
- **Phone sign-in:** Nigerian numbers only, 6-digit code valid 10 minutes, locked after 5 wrong attempts, per-number and per-IP limits, and a global daily SMS cap.
- **Sessions:** database rows with a new id on every sign-in; "sign out of all devices" works.

**Consent and onboarding (F3, P1/P2/P5)**
- 18+ confirmation is required before onboarding can finish.
- Consent is unticked by default, recorded with policy version `2026-11-v1`, and "Not now" is allowed (general ratings only).
- Health needs can't be saved without consent (server-enforced). Withdrawing consent deletes them.

**Health profile (F4, H6)**
- 3 conditions, **10 allergens** (fish, crustaceans, molluscs, peanut, tree nuts, milk, egg, gluten, soy, sesame) and lactose intolerance, with lexicons including Nigerian names, plus custom avoid words. Rules version is now `2026.11.1`.
- Autosave. Strict server-side validation: unknown values are rejected, not dropped.
- Encrypted at rest with AES-256-GCM, bound to the user id, so a ciphertext copied to another user's row won't decrypt.

**Guest mode (F5, W5, B6):** `/browse` shows general ratings. Viewed products are remembered on the device (ids only), the app asks the browser to persist storage, and history is merged into the account after sign-up.

**Privacy controls (F19, P3/P9):**
- Download my data as JSON, and scan history as CSV (spreadsheet-formula-safe).
- Delete health data, withdraw consent, and delete account (type DELETE to confirm).

**Roles (S5)**
- user, reviewer and admin, enforced on the server.
- Staff pages also need **fresh two-step verification** (TOTP, 12-hour lifetime per session) with replay protection.
- Staff access is audited.

**Also fixed during Phase 2**
- The confirm and reset pages used `referrer: no-referrer`, which makes browsers send `Origin: null` on the form post, and the cross-site check rejected it. They now use `same-origin`.
- The test-only flag that relaxes production checks is now ignored unless `APP_URL` is a loopback address, so setting it on a real deployment does nothing.

## Known gaps carried forward

1. **Provider accounts** (database, Resend, Termii, Turnstile) need creating; see the table above.
2. **Still no git repository**, so CI only runs once the code is pushed to GitHub.
3. **Viewing a result counts as a scan.** Phase 3 replaces this with real scan, search and photo actions.
4. **Error monitoring** is still a redacted log line; no vendor chosen.
5. **Key rotation for `HEALTH_DATA_KEY`**: ciphertexts are versioned (`v1:`), but there's no rotation tool yet. Do this before launch (Phase 8).
6. **Email bounces and complaints** (Resend webhooks) aren't handled yet.
7. **Local-language allergen words** and the clinical weights still need native-speaker and dietitian review (launch gates).

---

# What's next: Phase 3, catalogue and lookup (plan weeks 4–8)

1. **Products in the database:**
   - Products and immutable product versions, categories, and normalisation on import: kJ → kcal, sodium → salt, per serving → per 100 g (H13/H14).
   - Replace the demo catalogue in `dal.ts`.
2. **Open Food Facts:**
   - Lookup by barcode with caching.
   - "Open Food Facts" badge, never eligible as an alternative until verified (D4).
   - ODbL attribution (D5).
3. **Search:** typo-tolerant search by name and brand with a category filter (Postgres trigram first), plus empty and error states (B5).
4. **Barcode scanner:**
   - Native `BarcodeDetector`, falling back to the ZXing WebAssembly decoder, plus manual entry with check-digit validation and photo-of-barcode upload (W3).
   - Camera-permission help, and "Open in your browser" for WhatsApp, Instagram and Facebook in-app browsers (W4).
5. **Scans become real actions:** scan, search and photo create the scan row (gap 3 above).
6. **Admin catalogue editor:** create, edit, version and merge products, with the four-eyes rule on allergen, ingredient and band-changing edits (A2/A3).
7. **Decide CDN caching for `/p/*`** ([decision 0001](decisions/0001-dynamic-rendering-with-nonce-csp.md)).
8. **The product-seeding sprint** (about 500 verified SKUs) continues in parallel.
