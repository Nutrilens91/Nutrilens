# Phase 1 — Foundations: done

Completed 2026-11-16. Plan reference: [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md) §6, row P1.

## Exit criteria

| Criterion | Result |
| --- | --- |
| All prototype scenarios pass as unit tests | **Pass**: 58 tests in `packages/rules` (golden scenarios, FSA boundaries, property tests, lexicon, ranking integrity) |
| Personalised-route cache test passes | **Pass**: `apps/web/e2e/security.spec.ts` (W1), against a production build |
| Lint, types, unit tests in CI | **Pass**: `npm run check` (77 unit tests total) |
| Performance budget | **Pass** (mobile, simulated throttling): performance 98, accessibility 100, best practices 100, LCP ≈ 0.93 s, CLS 0, JS 142 KB of a 170 KB budget, TBT 153–170 ms of a 200 ms budget |

## What was built

**`packages/rules`: the assessment engine, ported from the fixed prototype**
- Bands, continuous points, weight merging, the red cap, the missing-data rule, allergen and intolerance lexicons (plurals, local names, exclusions, accent-insensitive, regex-safe), "may contain", custom avoid words, alternatives (verified only, takes no commercial input), intake estimates, compare.
- Rules are versioned (`2026.11.0`), and every assessment records the version it used.

**`packages/ui`: design tokens** from the prototype (colours, type, radii, 44 px tap targets).

**`apps/web`: the Next.js 16.4 app shell**
- Public area: welcome page, demo sign-in, public product page `/p/[id]` (general rating only, escaped JSON-LD).
- Private area: home, personal result `/result/[id]` with alternatives, scan detail, profile, and placeholders for History and Insights.
- Responsive navigation: bottom tab bar on phones, side rail at 960 px and above. Skip link and focus styles included.
- Error pages that never expose details, and a server error hook that logs one redacted JSON line per error.

**Web-specific risk fixes in place (plan §4.6)**

| Risk | How it's handled | Proven by |
| --- | --- | --- |
| W1: one user's result served from a shared cache | Every non-public path is sent `private, no-store` (fail closed). ESLint bans caching APIs in `(private)` and `api/`. | e2e W1 tests (2 users, same URL, different bodies, private headers) |
| W2: public pages leaking personal data | ESLint bans cookie and session imports in `(public)`. | e2e: signed-in and anonymous HTML identical (apart from the nonce), no personal strings |
| W7: injected scripts (XSS) | Strict per-request nonce CSP; no inline styles or raw HTML (ESLint); JSON-LD escaping | Unit + e2e header tests; zero CSP violations in browser runs |
| W8: forged requests, clickjacking | Origin check on state-changing routes, HttpOnly + SameSite=Lax cookies (`__Host-` prefix in production), `frame-ancestors 'none'`, X-Frame-Options, HSTS in production | e2e: cross-site POST → 403; cookie flags |
| W9: guessing other users' IDs | Session-scoped data-access layer is the only way to read user data (ESLint); other users' records → 404 | e2e: another user's scan → 404, same as a missing one |
| W13: heavy pages | Server components; Lighthouse budget in CI | Lighthouse run above |
| P8: logs leaking personal data | Request redaction: no cookies or auth headers, query values hidden, IP truncated | Unit test |

## Deviations from the plan (and why)

- **npm workspaces instead of pnpm + Turborepo.** pnpm wasn't installed, and npm workspaces cover the need at this size. Add Turborepo when builds get slow.
- **Cache Components off; every page rendered per request.** A strict nonce CSP can't work with prerendered shells in Next.js 16.4. See [decisions/0001](decisions/0001-dynamic-rendering-with-nonce-csp.md). Revisit for `/p/*` in Phase 3.
- **Next.js 16 renamed middleware to `proxy.ts`.** Security headers live there and in `next.config.ts`.
- **Error monitoring** is a redacted structured log only. Choosing a vendor (Sentry or similar) is a pending decision; the hook point is `src/instrumentation.ts`.
- **Preview deployments** aren't set up, because they depend on the hosting decision (plan §8, item 1).

## Known gaps carried forward

1. The repo is **not under git yet**, and CI only runs once it's pushed to GitHub.
2. **Demo sign-in** (`NUTRILENS_DEMO_AUTH`) and the in-memory `demo-store.ts` are stand-ins. Both are replaced in Phase 2; the `dal.ts` function signatures stay.
3. Total blocking time is 153–170 ms against a 200 ms budget. Watch it as features land.
4. `npm audit`: 0 issues in production dependencies; 7 moderate in dev-only lint tooling (`minimatch`). Update when upstream releases a fix.

---

# What's next: Phase 2, accounts and health profile (plan weeks 2–5)

## Decisions needed before Phase 2 starts

| Decision | Why it blocks | Recommendation |
| --- | --- | --- |
| Hosting and database region | Database, backups and the NDPA cross-border transfer analysis depend on it | Managed Postgres (Neon or Supabase) plus Vercel or a Node host, in the region closest to Nigeria that the provider offers; document the transfer safeguards |
| Auth approach | Sessions, OTP, password storage | Keep our own session cookie (already built and tested) with Auth.js or Supabase Auth for sign-up, OTP and reset flows |
| Email and SMS providers | Verification, reset, OTP | Email first (cheap); SMS fallback with a spending cap |
| CAPTCHA | W10 (fake sign-ups, SMS cost abuse) | Cloudflare Turnstile |

## Phase 2 build list

1. **Database** (`packages/db`): users, sessions, consents, health_profiles (field-encrypted), with migrations. Replace `demo-store.ts`. `dal.ts` keeps its session-scoped signatures. Add Postgres row-level security as a second layer.
2. **Accounts (F2):** email + password, phone OTP, email verification, password reset, sign out of all devices. Generic replies on every auth form (W11). Rate limits and Turnstile (W10).
3. **Consent and age gate (F3, P1/P2/P5):** unticked consent recorded with its policy version; withdrawal deletes health data.
4. **Onboarding and health profile (F4, H6):** conditions, allergies and intolerances (extend the lexicons: fish, crustaceans, molluscs, peanut, tree nuts, milk, egg, gluten, soy, sesame), custom avoid words, autosave.
5. **Guest mode (F5, W5, B6):** general ratings, browser-stored history, merged at sign-up; `navigator.storage.persist()`.
6. **Privacy controls (F19, P3/P9):** download my data (JSON + CSV), delete health data, delete account.
7. **Roles (S5):** user / reviewer / admin, enforced on the server; two-factor sign-in for admins.
8. **Remove demo sign-in** and its environment flag.

**Phase 2 is done when:** a user can sign up with valid consent, set needs, see personal results, export and delete their data, and a guest's history merges on sign-up. All Phase 1 security tests still pass, plus new tests for auth, rate limits, role checks and row-level security.

**Then Phase 3** (catalogue and lookup): product schema with versions, Open Food Facts integration, search, the barcode scanner with fallbacks (W3/W4), the admin catalogue editor, and the ~500-product seeding sprint, which can start now in parallel because it needs people, not code.
