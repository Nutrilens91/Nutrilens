# Phases 6–8: logging and alerts, PWA, hardening and launch gates

Built 2026-11-16 to 2026-11-17, as four parallel workstreams (6A, 6B, 7, 8) merged and tested
together. Plan reference: [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md) §6, rows P6–P8.

## Exit criteria

| Phase | Criterion | Result |
| --- | --- | --- |
| P6 | Changing a lexicon entry triggers alerts for affected users | **Pass** (`phase6-alerts.test.ts`: adding a lexicon word and publishing alerts exactly the three affected test users) |
| P7 | Installs on Android Chrome and iOS Safari; works offline for recent items; axe and Lighthouse budgets green | **Automated parts pass** (`pwa.spec.ts`, `a11y.spec.ts`, Lighthouse: see Totals). Installing on real phones is a manual check (below). |
| P8 | All launch gates met | **Not yet.** The engineering is done; the gates need people (see "Launch gates"). |

**Totals (2026-11-17):**
- **Unit tests:** 599, all passing (web 441, rules 139, db 19).
- **End-to-end tests:** 103 passed, 0 failed; 61 skipped by design (repeats on the second screen size).
- **Lighthouse (mobile, simulated 3G, 7 pages × 3 runs):** performance 89–100 per run,
  largest contentful paint about 0.93 s on every page, JavaScript about 150 KB, no third parties.
  Total blocking time is over the 200 ms budget on whichever 1–2 pages happen to run while the
  machine is busy (220–265 ms medians, moving between pages from one run to the next, on pages
  with the same JavaScript). That is machine noise, as in Phase 5; confirm on CI, which is the
  source of truth.

## What was built

### Phase 6A: history, saved list, consumption log, insights
- `/history`: every scan, 20 per page; each opens the stored result as assessed. A Saved tab.
- Save button on both result pages (works without JavaScript).
- "Did you eat this?" on each scan: quarter-pack stepper (¼–3 packs) previewing sugar, salt and
  kcal. The server computes the numbers itself; an entry sent twice is stored once (`clientId`).
- `/insights`: 7- and 30-day totals and daily averages ("at least" when a label value is
  missing), CSV download at `/api/me/log.csv`.
- Data export now includes saved products, the log and notifications.

### Phase 6B: notifications, safety alerts, partner offers
- Inbox at `/notifications`, unread count on Home, email copies switch on Profile.
- Safety alerts: nightly re-check, plus immediately when rules are published or a product edit
  goes live. People who saved a product or ate it in the last 30 days are alerted if their result
  became Caution or Not suitable. Alerts never name the allergy, condition or product.
- Partner offers: partner and price-import admin pages, "Where to buy" on result and product
  pages, prices older than 14 days hidden, a disclosure step before every link, and
  `/go/[offer]` that follows only the stored, verified partner URL.

### Phase 7: PWA and resilience
- Hand-written service worker (`public/sw.js`) with rules mirrored in `src/lib/sw-policy.ts`
  and cross-checked by tests. Design and privacy reasoning:
  [decision 0003](decisions/0003-offline-cache.md).
- Offline: public pages and the person's 20 most recent results (7 days) are kept; everything
  personal is wiped on sign-out by three independent layers (client, worker, `Clear-Site-Data`).
- Offline queue for log entries in IndexedDB, tied to the session; replayed when back online and
  via Background Sync. "N entries waiting to send" indicator under the log form.
- Install: manifest with maskable PNG icons, Android install prompt, iOS "Add to Home Screen"
  hint (dismissible), `/offline` page.
- Accessibility pass (WCAG 2.2 AA): skip link, landmarks, focus, target sizes, form errors tied
  to fields, reduced motion, reflow at 320px. axe-core checks in `e2e/a11y.spec.ts`.
- Stricter Lighthouse budgets (performance ≥ 0.9 mobile, accessibility and best practices
  ≥ 0.95, JS ≤ 170 KB, total ≤ 400 KB, no third parties).

### Phase 8: hardening and launch readiness
- `/admin/launch` (admin + MFA) and `npm run launch:check -w @nutrilens/web` (exit code 1 while
  any gate is unmet). Measured gates come from the database; manual gates are signed off by an
  admin with evidence, and version-bound sign-offs expire when the rules version changes.
- Privacy-respecting analytics: daily counters only ([analytics.md](analytics.md)).
- Authorisation sweep: `e2e/phase8-authz.spec.ts` enumerates every route from the filesystem.
  Findings: [security/findings.md](security/findings.md). Pentest brief:
  [security/pentest-scope.md](security/pentest-scope.md).
- Load tests (k6) for product page, lookup, search and the signed-in scan flow:
  [scripts/load/README.md](../scripts/load/README.md).
- Backups and restore drill: [scripts/ops/README.md](../scripts/ops/README.md),
  [runbooks/restore-drill.md](runbooks/restore-drill.md), verifier
  `npm run restore:verify -w @nutrilens/web`. Key rotation design:
  [runbooks/key-rotation.md](runbooks/key-rotation.md).
- Compliance drafts: [compliance/dpia.md](compliance/dpia.md),
  [compliance/ndpc-checklist.md](compliance/ndpc-checklist.md); draft `/privacy`, `/terms`,
  `/disclosure` pages, each marked "Draft — under legal review".
- Closed beta: [beta-plan.md](beta-plan.md) and the `BETA_INVITE_CODES` invite-only switch.

## Fixed while merging (2026-11-17)

- `/privacy`, `/terms` and `/disclosure` were missing from the public route list, so they were
  sent `private, no-store` and never saved offline. Added in all three places (worker v`p7-2`).
- The beta invite switch had no field on the sign-up page: turning it on would have refused
  every new account. The field now appears while the switch is on.
- `/browse` scrolled sideways at 320px: the search row's "grow" rule hit the hidden label
  instead of the input.
- Home's notifications link had an `aria-label` that hid its visible count (WCAG 2.5.3).
- The desktop brand link sat outside any landmark; now in a `<header>`.
- The install card appeared after load on guest `/browse/*` pages and became their largest paint
  (about 3 s on `/browse/scan`). It now shows only on signed-in Home and History.
- Profile's "Email copies are on." was split into separate text nodes in the HTML.
- Test fixes: the W2 "public page identical for everyone" check now ignores React's streaming
  order (it still fails on any changed text); the form-error test no longer matches Next.js's
  empty route-announcer alert.

## Launch gates

All are tracked on `/admin/launch`. Status in a fresh database: every gate is **not met**.

| Gate | How it's met | Who |
| --- | --- | --- |
| No open critical/high security findings | External pentest + retest; fix **F-01** (high) first | Security firm, engineering |
| Dietitian approved the live rules version | Sign-off naming the version | Registered dietitian |
| DPIA complete, privacy policy live | DPIA signed; `/privacy` set to final | DPO, counsel |
| ≥ 500 verified SKUs | Measured | Catalogue team |
| Not-found rate < 35% (14 days) | Measured during the beta | Beta |
| Median review turnaround < 48 h | Measured from the audit log | Reviewers |
| Legal review, NDPC steps | Checklists signed off | Counsel |
| Restore drill (90 days), load test (60 days) | Runbooks signed off | Engineering |
| Native-speaker check of local allergen words | Sign-off naming the rules version | Reviewers |

## Manual checks still to do

- **Install on Android Chrome:** open the staging URL, accept the install prompt, launch from
  the home screen (standalone, green theme), open a result, switch to airplane mode, reopen it
  ("saved copy" banner), log an entry (queued), go online (sent), sign out, go offline again:
  the result must no longer open.
- **Install on iOS Safari:** Share → Add to Home Screen (the hint explains this), then the same
  offline steps. Background Sync isn't supported on iOS; the queue sends when the app is next
  opened online.
- Screen reader pass (TalkBack, VoiceOver) on scan, result, log and insights.

## Open items

Internal findings F-01 to F-07 and X-08 to X-10 were fixed on 2026-11-17 (see
[security/findings.md](security/findings.md)); F-01 went with "keep history, re-store results as
general ones". Production now needs `TRUST_PROXY` set explicitly. Users and roles (A6) now has an admin page, `/admin/users` (2026-11-17;
`users-admin.test.ts`, `e2e/users.spec.ts`). Still open from the audit: only `/help/allergies`
exists under help (F20).
