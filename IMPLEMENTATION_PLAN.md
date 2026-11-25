# NutriLens — Web App Implementation Plan

As of 2026-11-16. Source: the "NutriLens App Flow Prototype" design canvas (revised the same day with the rules fixes in section 3).

**Status:** Phases 1–5 complete (foundations; accounts and health profile; catalogue and lookup; assessment and decisions; submissions and review). See [docs/phase-1.md](docs/phase-1.md), [docs/phase-2.md](docs/phase-2.md), [docs/phase-3-4.md](docs/phase-3-4.md) and [docs/phase-5.md](docs/phase-5.md) for results, deviations and the Phase 6 build list. Still open from P3: the seeding sprint (300+ verified SKUs).

NutriLens will be a **mobile-first, responsive web app**. It is installable as a Progressive Web App (PWA), so it can sit on a phone's home screen without an app store. Shoppers in Nigeria scan or search a packaged food and see how it fits their declared health needs. The app flags allergens, suggests verified better products with disclosed partner links, and logs what they actually ate. Products missing from the catalogue are added by users and checked by reviewers. The plan below covers every feature the app needs, every loophole found in the prototype or the product design with its fix, and a delivery schedule of **8 phases over about 22 weeks**.

---

## 1. Feature inventory (definition of "complete")

Each feature is tagged by when it ships: **MVP** means the public launch, **v1.1** means within about 8 weeks after launch.

### 1.1 Shopper features

| # | Feature | Details | Release |
| --- | --- | --- | --- |
| F1 | Landing and welcome | What the app does, a "not medical advice" note, Create account / Try as guest | MVP |
| F2 | Accounts | Email + password, phone OTP sign-in, email verification, password reset, sign out, sign out of all devices | MVP |
| F3 | Age gate and consent | 18+ confirmation. Health-data consent is **unticked by default** and is recorded with its policy version. It can be withdrawn later. | MVP |
| F4 | Health profile | Conditions (high blood pressure, diabetes, weight loss). Allergies: fish, crustaceans, molluscs, peanut, tree nuts, milk, egg, gluten, soy, sesame. Intolerances (lactose). Custom "avoid" words. All editable with autosave. | MVP (more conditions in v1.1) |
| F5 | Guest mode | General ratings only. History is kept in the browser and merged into the account on sign-up. | MVP |
| F6 | Barcode scan | Camera scanning in the browser, plus manual barcode entry and "upload a photo of the barcode" as fallbacks | MVP |
| F7 | Search | By name or brand, typo-tolerant, with category filter and a source badge (Verified / Open Food Facts / Unverified) | MVP |
| F8 | Result page | Status (Good / Moderate / Poor match, Caution, Not suitable, Not enough data), score, evidence lines, product match confidence, data completeness, nutrition per 100 g/ml with bands, highlighted ingredients, "may contain" statement, Save, Share | MVP |
| F9 | Public product page | A shareable, search-engine-indexable page showing the **general** rating only. Personal results never appear on it. | MVP |
| F10 | Alternatives | Same category, verified only, passing allergy, intolerance and "may contain" checks, ≥10 points better. Ranked by score only. | MVP |
| F11 | Partner purchase | Disclosure sheet, price with an "as of" date, tracked redirect to the partner | MVP |
| F12 | Compare | The user chooses 2 products (3 in v1.1). Values per 100 g/ml, lower value in bold, no overall winner. Unverified products are marked. | MVP |
| F13 | Consumption log | Eaten / Not eaten on each scan. Quantity stepper based on the real pack size. Estimated sugar, salt and kcal. Edit or delete entries. | MVP |
| F14 | Insights | 7- and 30-day totals and a trend chart. Caveat: "packaged foods you logged only". Totals are shown as lower bounds when data is missing. CSV export. | MVP (trend chart v1.1) |
| F15 | History and saved | Past results open **as they were** (stored snapshot), with a "Re-check with today's data" action. Saved list. | MVP |
| F16 | Submit a product | 3 photos (front, ingredients, nutrition). Text is read automatically from the label and prefilled, with fields to check flagged. Submit, then track status in "My submissions"; resubmit when a fix is requested. | MVP |
| F17 | Report a problem | "Label differs", "wrong nutrition", "allergen missing", with an optional photo. Goes to the reviewer queue. | MVP |
| F18 | Notifications | In-app inbox, email, and web push (opt-in). Covers submission decisions and **safety alerts** when a saved or recently eaten product becomes Not suitable or Caution. | MVP (push v1.1) |
| F19 | Settings and privacy | Edit account, manage consent, download my data (JSON + CSV), delete health data, delete account, language, notification preferences | MVP |
| F20 | Help and legal | FAQ, how scores work, privacy policy, terms, affiliate disclosure, contact/feedback | MVP |
| F21 | Languages | English at launch. Pidgin, Yoruba, Hausa and Igbo for the interface and allergen words in v1.1. | v1.1 |
| F22 | Family profiles | Several health profiles under one account, switchable on the result page | v1.1 |

### 1.2 Reviewer and admin features (same web app, `/admin`, role-gated)

| # | Feature | Details | Release |
| --- | --- | --- | --- |
| A1 | Review queue | Submissions and reports; photo beside each extracted field, inline correction, duplicate check, Approve / Ask for fix / Reject (reason required), claim/lock an item so two reviewers don't collide | MVP |
| A2 | Four-eyes rule | Changes to **allergens, ingredients or a nutrient that moves a band** need a second reviewer before going live | MVP |
| A3 | Catalogue editor | Create and edit products. Every save creates a new immutable version. Merge duplicates. Categories. | MVP |
| A4 | Rules and lexicon editor | Thresholds, weights, red-cap, allergen word lists with exclusions. Saved as draft → **impact preview** (how many products change status) → publish as a new rules version. | MVP |
| A5 | Partners and offers | Partner records, product↔offer links, price import (CSV or API), offer expiry | MVP |
| A6 | Users and roles | Search users, assign reviewer/admin, suspend submitters, view submitter reputation | MVP |
| A7 | Audit log | Append-only record of every review, catalogue, rules, role and data-export action | MVP |
| A8 | Dashboard | Scans per day, not-found rate, queue size and turnaround, OCR accuracy, affiliate clicks | v1.1 |

### 1.3 Platform features

Responsive layout (phone first, works on desktop), offline support for recent results, error and empty states for every screen, accessibility to WCAG 2.2 AA, privacy-respecting analytics, monitoring and alerting, backups, CI/CD with preview deployments, and feature flags.

---

## 2. Architecture

```
Browser (phone or desktop)
  Next.js app (App Router, TypeScript, React Server Components)
   ├─ PWA: service worker (offline shell, cached recent results, queued logs)
   ├─ Scanner: BarcodeDetector API → zxing-wasm fallback → manual entry
   ├─ Public pages (SSR, cacheable): /p/[barcode]-[slug] — general rating only
   ├─ Private pages (no shared cache): result, history, insights, profile
   └─ /admin (role-gated)
        │
  Server (Next.js route handlers / server actions)
   ├─ Auth (Auth.js or Supabase Auth): sessions in httpOnly cookies
   ├─ Assessment service ◄── packages/rules (pure TS, versioned, unit-tested)
   ├─ Product service: catalogue → Open Food Facts (cached) → not found
   ├─ Submission service → job queue (pg-boss) → OCR worker
   ├─ Offers service + /go/[offerId] redirect
   └─ Notification service (email, web push, in-app)
        │
  PostgreSQL (Neon / Supabase)  ·  pg_trgm full-text search (Meilisearch if needed)
  Object storage (S3 / Cloudflare R2) — private bucket, signed URLs
  OCR worker (Node): cloud OCR / vision model → parser → plausibility checks
```

**Why these choices:**

- **Next.js on one codebase** covers the shopper app, the public product pages (good for search traffic) and the admin. Server components keep the browser bundle small, which matters on low-end Android phones and 3G.
- **Rules live in one shared, versioned package.** The server is authoritative. The browser uses the same package only for offline previews, labelled "preview".
- **The camera needs HTTPS and permission.** BarcodeDetector is unavailable in iOS Safari and Firefox, so the WebAssembly ZXing decoder is the fallback, and manual entry is always visible.

**Monorepo:** `apps/web` (Next.js), `apps/worker` (OCR and jobs), `packages/rules`, `packages/db` (Drizzle or Prisma schema and migrations), `packages/ui`.

---

## 3. Assessment rules (fixed specification)

These rules are already implemented in the revised prototype. Port them into `packages/rules` as the first task.

1. **Bands.** Values are per 100 g (food) or per 100 ml (drink). At or below the low threshold is green, above the high threshold is red, anything between is amber.
   - Food: sugars 5/22.5 g, fat 3/17.5 g, saturates 1.5/5 g, salt 0.3/1.5 g.
   - Drink: sugars 2.5/11.25, fat 1.5/8.75, saturates 0.75/2.5, salt 0.3/0.75.
   - These are the UK FSA front-of-pack thresholds. The calorie bands (food 150/400 kcal, drink 20/60 kcal) are labelled as a **NutriLens guide**, because the FSA sets none.
2. **Points are continuous, not stepped.** Green runs from 100 down to 80, amber from 80 to 40, and red from 40 down to 0, reaching 0 at twice the high threshold. A small reformulation now moves the score.
3. **Weights.**
   - High blood pressure: salt ×3, saturates ×1.
   - Diabetes: sugars ×3, saturates ×1.
   - Weight loss: kcal ×2, fat ×2, sugars ×2, saturates ×1.
   - With several conditions, each nutrient takes its highest weight. With none, sugar, fat, saturates and salt are weighted equally (the general score).
4. **Red cap.** If a nutrient with weight ≥2 is red, the score is capped at **45%** and the reason is shown. A high-sugar drink can no longer read as "Moderate" for someone with diabetes.
5. **Allergens.** Each allergen has a curated word list with plurals, synonyms, local names (ede, oporo, okporoko, titus — to be confirmed by native speakers) and exclusions (coconut milk, cocoa butter, shea butter, lactose-free milk…).
   - A hit in the ingredients means **Not suitable**, with no score.
   - An intolerance hit means **Caution**, still scored.
6. **"May contain".** A trace statement that matches one of the user's allergies or intolerances means **Caution**, and the product is excluded from alternatives.
7. **Missing data.** Missing nutrients are dropped from the score.
   - If the missing weight totals ≥2, the status is **Not enough data** and no score is shown.
   - Insights totals are marked as lower bounds when a logged item had gaps.
8. **Evidence lines.** One line per allergen, trace or intolerance hit, every red nutrient, every missing value, and the cap if applied. "No conflicts found… not a guarantee of safety" appears only when nothing else applies.
9. **Alternatives.**
   - Same category; `verified = true`; completeness ≥5 of 6; status Scored (not Caution).
   - Score at least 10 points higher; top 3, ranked by score only.
   - Each shows reasons such as "62% less salt per 100 g".
10. **Completeness fields (6):** name, brand, pack size, ingredients, full nutrition panel, category.

---

## 4. Loopholes and their fixes

**Status key:**
- **Fixed in prototype:** already corrected on the canvas.
- **Build:** the fix is part of the phase named.
- **Policy:** needs a decision or a legal step as well as code.

### 4.1 Health and safety logic

| ID | Loophole | Risk | Fix | Status |
| --- | --- | --- | --- | --- |
| H1 | Alternatives ignored verification | An unverified, incomplete product is recommended as "verified" | Filter on `verified` and completeness ≥5 | Fixed in prototype; Build P4 |
| H2 | Allergen matching was literal ("shrimps", local names missed) | A seafood-allergic user is told a product is fine | Curated lexicons with plurals, synonyms, local names and exclusions; admin-editable and versioned | Fixed in prototype (starter list); Build P4 + linguist review |
| H3 | "May contain" statements ignored | Cross-contact risk hidden | Caution status, evidence line, excluded from alternatives | Fixed in prototype |
| H4 | Sub-ingredients hidden in brackets, e.g. "seasoning (contains fish)" | Allergen missed | Ingredient parser flattens nested lists before matching | Build P4 |
| H5 | Allergens written as E-numbers or technical names (casein, albumin) | Allergen missed | Lexicon includes technical names; extend per allergen | Build P4 |
| H6 | Users with an allergy not on the list | Allergen missed | "Custom avoid words" in the profile, matched like the lexicon | Build P2 |
| H7 | Three-step score caused ties; a reformulation inside a band changed nothing | Misleading rankings | Continuous points | Fixed in prototype |
| H8 | A red key nutrient could still score "Moderate" | Diabetic user steered to a high-sugar drink | Red cap at 45% with an explanation | Fixed in prototype |
| H9 | "No conflicts found" shown while non-priority nutrients were high | False reassurance | Every red nutrient is listed in the evidence | Fixed in prototype |
| H10 | Calorie bands presented as FSA | Misattributed guidance | Labelled as a NutriLens guide | Fixed in prototype |
| H11 | Missing nutrients crashed or skewed scores | Wrong score shown confidently | Not enough data status, "Not on label" rows, lower-bound totals | Fixed in prototype |
| H12 | Ingredient chips highlighted by substring (coconut milk lit up) | Confusing, erodes trust | Match each ingredient with the same lexicon and exclusions | Fixed in prototype |
| H13 | Labels give kJ only, sodium not salt, or values per serving only | Wrong bands | Normalise on import: kJ÷4.184 → kcal, salt = sodium×2.5, per-serving → per-100 using serving size. Refuse to score if the serving size is unknown. | Build P3 |
| H14 | Drinks labelled per 100 g | Wrong threshold table | Store the label basis and treat per-100 g drinks as ≈per-100 ml with a note | Build P3 |
| H15 | Rules or product data change after a user saved or ate a product | User not told it is now unsafe | Nightly re-assessment of saved and last-30-day eaten items. A move to Not suitable or Caution triggers a **safety alert**. | Build P6 |
| H16 | The health profile changes but cached results don't | Stale personal result | Cache key includes the profile hash and rules version | Build P4 |
| H17 | Weights and wording unreviewed clinically | Harmful guidance | Registered dietitian signs off the rules version before launch; rules changes need admin + dietitian approval | Policy, P8 gate |
| H18 | Users treat the app as a guarantee | Harm to people with severe allergies | Persistent "always check the pack" line on Not suitable and Caution results; a dedicated severe-allergy FAQ | Build P4 |

### 4.2 Data quality and catalogue integrity

| ID | Loophole | Risk | Fix | Status |
| --- | --- | --- | --- | --- |
| D1 | One barcode reused for a reformulation, a different size or another country's variant | Wrong data shown | Product versions with an effective date; a "label differs?" report; the reviewer creates a new version or a variant | Build P3/P5 |
| D2 | OCR decimal slips (1.2 g vs 12 g) | Wrong band, wrong score | Plausibility checks: sugars ≤ carbohydrate, any per-100 g value ≤100, salt ≈ sodium×2.5, energy ≈ 4·carb + 4·protein + 9·fat (±15%). A failure flags the field for the user and the reviewer. | Build P5 |
| D3 | Pending submissions used for assessments | Unchecked data reaches users | Pending products are visible only to their submitter, marked "unverified, not scored for you" | Fixed in prototype design; Build P5 |
| D4 | Open Food Facts data unchecked | Inaccurate data | Shown with an "Open Food Facts" badge, never eligible as an alternative until a reviewer verifies it | Build P3 |
| D5 | Open Food Facts licence (ODbL) | Licence breach | Attribution on every page using its data; keep OFF-derived data separable; get legal advice on share-alike before mixing it into the verified catalogue | Policy, P3 |
| D6 | Duplicate products (same item, different barcodes or names) | Split history, confusing search | Duplicate check on submission (barcode, then fuzzy name + brand + size); an admin merge tool that keeps redirects | Build P5 |
| D7 | Category mistakes | Absurd alternatives (noodles → biscuits) | Category is a required reviewed field; alternatives match on the leaf category | Build P3 |
| D8 | Thin catalogue at launch | Most scans hit "not found" | Seeding sprint: about 500 top SKUs photographed and verified before beta; track the not-found rate | Build P3 (ongoing) |
| D9 | Stale prices (placeholders in the prototype) | Misleading purchase info | Price import with `as_of`; the page shows "Price as of {date}, partner checkout is final"; offers older than 14 days are hidden | Fixed in prototype (label); Build P6 |

### 4.3 Submissions, reviewers and abuse

| ID | Loophole | Risk | Fix | Status |
| --- | --- | --- | --- | --- |
| S1 | Spam or fake submissions | Reviewer overload | Account required; limit of 10 submissions per day; submitter reputation (approval rate) sets the queue priority and limit | Build P5 |
| S2 | A brand sabotaging a competitor through reports or edits | Wrong data on a rival product | Four-eyes approval on safety-relevant changes (A2); conflict-of-interest flag for reviewers; full audit trail | Build P5 |
| S3 | Malicious or inappropriate uploads | Legal and safety issues | File type and size checks, re-encode images, strip EXIF/GPS, automated image moderation, private bucket | Build P5 |
| S4 | Two reviewers edit the same item | Lost corrections | Claim/lock with timeout; optimistic concurrency on versions | Build P5 |
| S5 | Reviewer dashboard reachable by anyone (prototype) | Data tampering | Server-side role checks on every admin route and action; `/admin` requires two-factor authentication | Build P1 |
| S6 | Audit entries editable | No accountability | Append-only table, no update or delete privileges, nightly export | Build P5 |

### 4.4 Commercial integrity (partners)

| ID | Loophole | Risk | Fix | Status |
| --- | --- | --- | --- | --- |
| C1 | Commission influencing the ranking | Loss of trust; possible breach of consumer-protection law | The ranking function takes no offer or commission input (enforced by type and by test); offers are joined after ranking | Build P4 |
| C2 | Partners editing product data | Biased data | Partners have no catalogue access; offers link to products by ID only | Build P6 |
| C3 | Missing disclosure | Breach of consumer-protection or advertising rules | Disclosure shown before every outbound partner link and on a dedicated page; seek legal review under Nigeria's FCCPA 2018 | Build P6; Policy |
| C4 | Click fraud or link tampering | Bad reporting, open redirect | `/go/[offerId]` accepts only stored URLs (no user-supplied target); rate-limited; bot filtering | Build P6 |

### 4.5 Privacy and compliance (Nigeria Data Protection Act 2023)

| ID | Loophole | Risk | Fix | Status |
| --- | --- | --- | --- | --- |
| P1 | Consent pre-ticked (prototype) | Invalid consent for sensitive data | Unticked by default; Continue is blocked until ticked; guest path offered | Fixed in prototype |
| P2 | Consent not provable or withdrawable | Compliance gap | `consents` table with policy version and timestamps; withdrawal deletes health data and switches to general ratings | Build P2 |
| P3 | "Delete my health data" did nothing (prototype) | Compliance gap | Hard delete of the profile plus the derived personal results; logs keep only product data; confirmation email | Fixed in prototype (demo); Build P2 |
| P4 | Deleted data survives in backups and logs | Compliance gap | Document backup retention (e.g. 30 days) in the privacy policy; never log health data; keep a deletion register | Policy + Build P8 |
| P5 | Children using the app | Child-data rules | 18+ age confirmation; guardian consent flow if minors are allowed later | Build P2 |
| P6 | Data stored abroad | Cross-border transfer rules | Choose a hosting region; document transfer safeguards; register with the NDPC if over the threshold; DPIA before launch | Policy, P8 |
| P7 | Health data readable by staff or in a breach | Harm, fines | Field-level encryption with keys in a KMS; reviewers never see health profiles; quarterly access review | Build P2 |
| P8 | Analytics leaking health data | Privacy breach | Never send conditions or allergies to analytics; self-hosted or privacy-first analytics with event allow-listing | Build P8 |
| P9 | Data export incomplete | Compliance gap | Export covers account, consents, profile, scans, logs, submissions and saved items as JSON + CSV | Build P2/P6 |

### 4.6 Web-specific risks

| ID | Loophole | Risk | Fix | Status |
| --- | --- | --- | --- | --- |
| W1 | Personal result pages cached by the CDN | **One user's health result shown to another** | `Cache-Control: private, no-store` on every personalised route; only `/p/*` public pages are cacheable, and they never read the session | Build P1 (test in CI) |
| W2 | Public product pages leaking personal data | Privacy breach | Public pages are rendered from the general score only; a separate component for personal results | Build P4 |
| W3 | Camera unavailable (desktop, permission denied, iOS) | User stuck | Manual barcode entry and photo upload always visible; clear permission help | Build P3 |
| W4 | In-app browsers (WhatsApp, Instagram) block the camera | User stuck | Detect the webview and show "Open in Chrome/Safari"; manual entry still works | Build P3 |
| W5 | iOS may evict PWA storage | Guest history lost | Prompt guests to create an account; the server is the source of truth for signed-in users | Build P2 |
| W6 | Offline or slow network | Blank screens, lost logs | Service-worker cache of the shell and recent results (marked "saved copy"); logs queued in IndexedDB and synced later | Build P7 |
| W7 | XSS from user-submitted product text | Account takeover | React escaping, no raw HTML, strict Content-Security-Policy, server-side sanitisation | Build P1/P5 |
| W8 | CSRF, clickjacking, session theft | Account takeover | SameSite=Lax httpOnly secure cookies, CSRF tokens on mutations, `frame-ancestors 'none'` | Build P1 |
| W9 | IDOR (guessing IDs of scans, logs or submissions) | Data leak | Every query scoped to the session user; UUIDs; authorisation tests | Build P1 |
| W10 | SMS-OTP pumping and fake signups | Cost blow-out | CAPTCHA (Turnstile) on signup and OTP; per-IP and per-number rate limits; spending caps | Build P2 |
| W11 | Account enumeration | Privacy leak | Generic messages on signup, login and reset | Build P2 |
| W12 | Catalogue scraping | Lost competitive asset | Rate limits, bot detection, terms of use | Build P8 |
| W13 | Heavy bundles on cheap phones | Slow app, users leave | Performance budget: under 170 KB JS on first load, scanner WASM lazy-loaded, LCP under 2.5 s on throttled 3G; Lighthouse in CI | Build P1 → P8 |

### 4.7 Behaviour bugs found in the prototype flow

| ID | Bug | Fix | Status |
| --- | --- | --- | --- |
| B1 | Opening a past scan created a new "Just now" scan and showed today's data, breaking "results keep the data and rules used at the time" | History opens the stored snapshot; "Re-check" creates a new scan | Build P6 |
| B2 | Eaten / Not eaten applied to "the first scan in the list", not the scan being viewed | Actions carry the scan ID | Build P6 |
| B3 | Log quantity assumed 70 g / 330 ml for every product | Uses the real pack size | Fixed in prototype |
| B4 | Compare auto-picked the second product, and would break if a category had one product | The user picks; empty and single-product states handled | Build P4 |
| B5 | Search box was static; no "no results" state | Live search, empty and error states | Build P3 |
| B6 | Guest could not save or log, with no explanation | Guests are told why and offered sign-up; their local history is merged later | Build P2 |

---

## 5. Data model

| Table | Key columns |
| --- | --- |
| `users` | id (uuid), email, phone, password_hash, role (`user`/`reviewer`/`admin`), mfa_enabled, reputation, status, created_at |
| `sessions` | id, user_id, expires_at, user_agent |
| `consents` | id, user_id, purpose, policy_version, granted_at, withdrawn_at |
| `health_profiles` | id, user_id, label ("Me", family name), conditions[], allergies[], intolerances[], custom_terms[] (encrypted), updated_at |
| `categories` | id, name, parent_id |
| `products` | id, barcode (unique per variant), category_id, kind, status (`verified`/`unverified`/`pending`/`rejected`), current_version_id, merged_into_id |
| `product_versions` | id, product_id, name, brand, pack_size_value, pack_size_unit, ingredients_text, ingredients_parsed (json), may_contain_text, nutr basis (`100g`/`100ml`/`serving`), serving_size, energy_kcal, fat_g, saturates_g, sugars_g, salt_g, carbs_g, protein_g, source, completeness, effective_from, created_by, approved_by[] |
| `rules_versions` | id, thresholds, weights, red_cap, lexicons, status (`draft`/`published`), published_at, approved_by[] |
| `scans` | id, user_id (nullable), profile_id, product_version_id, rules_version_id, result (json), method, eaten (null/true/false), created_at |
| `saved_items` | user_id, product_id, created_at |
| `consumption_logs` | id, user_id, scan_id, product_version_id, quantity, unit, sugar_g, salt_g, kcal (null allowed), eaten_at |
| `submissions` | id, user_id, barcode, status, ocr_fields (value, confidence, checks), user_edits, duplicate_candidates, claimed_by, claimed_until |
| `submission_photos` | id, submission_id, slot, storage_key, moderation_status |
| `reports` | id, user_id, product_id, type, note, photo_key, status |
| `review_actions` | id, target_type, target_id, reviewer_id, action, field_changes, reason, created_at — append-only |
| `partners` / `offers` | partner: name, url, active; offer: product_id, partner_id, price_ngn, url, as_of, expires_at |
| `affiliate_clicks` | id, offer_id, user_id, scan_id, ip_hash, created_at |
| `notifications` | id, user_id, type, payload, read_at, channels_sent |
| `push_subscriptions` | id, user_id, endpoint, keys |
| `audit_log` | id, actor_id, action, target, metadata, created_at — append-only |

---

## 6. Delivery phases

Team: 2 full-stack engineers, 1 backend/data engineer, part-time designer and QA, 1–2 catalogue reviewers from phase 3, and a dietitian advisor.

| Phase | Weeks | Scope | Done when |
| --- | --- | --- | --- |
| P1 Foundations | 1–2 | Monorepo, CI (lint, types, tests, Lighthouse), preview deploys, design tokens from the prototype, app shell + responsive bottom nav / desktop side nav, security headers and CSP, cache rules (W1), error monitoring, **port `packages/rules` with the prototype scenarios as tests** | All prototype scenarios pass as unit tests; the personalised-route cache test passes |
| P2 Accounts and profile | 2–5 | F2, F3, F4, F5, F19 (consent, export, deletion), RBAC + admin two-factor, CAPTCHA and OTP limits, field encryption | A user can sign up with valid consent, set needs, export and delete data; a guest can merge history |
| P3 Catalogue and lookup | 4–8 | Product schema + versions, normalisation (H13/H14), OFF integration + attribution, search, scanner with fallbacks (W3/W4), public product pages, admin catalogue editor, **seeding sprint** | Scan, search and manual entry all reach a product or "not found"; 300+ verified SKUs |
| P4 Assessment and decisions | 7–11 | Assess endpoint + snapshots, result page (F8), alternatives (F10), compare (F12), ingredient parser (H4), lexicon expansion, cache keys (H16), ranking test (C1) | The rules test suite and the "commission cannot change ranking" test pass; result in under 2 s on throttled 3G |
| P5 Submissions and review | 10–15 | F16, F17, OCR worker, plausibility checks (D2), dedupe (D6), moderation (S3), review queue with claim/lock and four-eyes (A1/A2), audit log, rules/lexicon editor with impact preview (A4) | A photo submission reaches Verified with two approvals on safety fields; every action appears in the audit log |
| P6 Logging, history, offers, alerts | 13–17 | F13, F14, F15 (snapshots, B1/B2), offers + price import + disclosure + redirect (F11, C2–C4, D9), notifications (F18), nightly re-assessment and safety alerts (H15) | Changing a lexicon entry triggers alerts for affected users in staging |
| P7 PWA and resilience | 16–19 | Service worker, offline cache, queued logs (W6), install prompt, accessibility pass (WCAG 2.2 AA), performance budget (W13) | Installs on Android Chrome and iOS Safari; works offline for recent items; axe and Lighthouse budgets green |
| P8 Hardening and launch | 18–22 | Penetration test, load test, backups and restore drill, DPIA and NDPC steps, dietitian sign-off, legal review (FCCPA, ODbL, terms), analytics, closed beta in Lagos/Abuja, fixes, public launch | All launch gates below are met |

**Launch gates.**
- No open critical or high security findings.
- Dietitian has approved the published rules version.
- DPIA is complete and the privacy policy is live.
- At least 500 verified SKUs.
- Beta not-found rate under 35%.
- Median review turnaround under 48 h.

**v1.1 (about 8 weeks after launch):** local languages (F21), family profiles (F22), more conditions (e.g. kidney disease, pregnancy), compare 3 products, trend charts, web push, admin dashboard (A8), per-portion warnings.

---

## 7. Testing strategy

- **Rules:** table-driven tests for every threshold boundary, the points curve, weight merging, the red cap, missing-data cases, allergen hits/plurals/exclusions/local names, "may contain", and alternatives eligibility. Golden tests replay the prototype scenarios:

| Product | Profile | Expected result |
| --- | --- | --- |
| Chicken Instant Noodles | Hypertension + seafood allergy | Not suitable; Wholewheat Veg Noodles offered at 82% |
| Low-Salt Chicken Noodles | Seafood allergy | Caution ("may contain crustaceans") |
| Zero Sugar Malt | Hypertension | Not enough data (salt missing) |
| Classic Malt Drink | Diabetes | Capped at 45% |

- **Property tests:** lowering any nutrient never lowers the score, and offer data never changes the ranking.
- **API and database:** integration tests on a Postgres container; authorisation tests for every route (IDOR); cache-header tests on every personalised route.
- **End to end (Playwright, mobile and desktop viewports):**
  - Sign up with consent → needs → scan → result → alternatives → partner disclosure → eaten → insights.
  - Unknown barcode → photos → pending → two reviewers approve → user notified.
  - Guest → sign up → history merged.
  - Delete health data → general ratings only.
- **OCR:** a labelled set of about 200 Nigerian label photos; track field accuracy and how often plausibility checks catch errors.
- **Accessibility and performance:** axe checks plus Lighthouse CI budgets on every PR.

---

## 8. Decisions needed from the team

1. Auth and hosting provider, and the data region (affects P6 cross-border transfer work).
2. OCR vendor and the budget per submission.
3. Launch partner retailers, and whether they offer a price API.
4. Reviewer staffing: in-house or contracted, and the turnaround promise.
5. Whether to store NAFDAC registration numbers on products (helps dedupe and trust).
6. Whether minors are in scope (adds a guardian consent flow).
7. Who confirms the local-language allergen words.
