# Phases 3 and 4: Catalogue, lookup, assessment and decisions

Completed 2026-11-16. Plan reference: [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md) §6, rows P3 and P4.

## Exit criteria

| Phase | Criterion | Result |
| --- | --- | --- |
| P3 | Scan, search and manual entry all reach a product or "not found" | **Pass.** Camera, photo, typed barcode and search each reach a stored result or a "not found" page, for guests and signed-in users (`e2e/catalogue.spec.ts`). |
| P3 | 300+ verified SKUs | **Not met: this is people's work, not code.** The tools are ready: editor, CSV import, four-eyes approval, and a "most-scanned barcodes we don't have" list. The dev/test database holds only the 6 demo products. |
| P4 | Rules test suite passes | **Pass:** 89 rules tests. |
| P4 | "Commission cannot change ranking" test passes | **Pass.** A property test attaches random commission, price and sponsorship fields to every candidate, and the ranking never changes. A type test also proves the ranking function has no parameter for offers. |
| P4 | Result in under 2 s on throttled 3G | **Partly measured.** Under Lighthouse's mobile throttling (1.6 Mbps, 150 ms latency, 4× slower CPU), the largest content appears in about 0.93 s on the product and scanner pages. A true 3G test (about 400 kbps) and real-device timing are still to do in Phase 7. |

**Totals:**
- **Unit tests:** 180, all passing (rules 89, web 77, db 14).
- **End-to-end tests:** 36, all passing (11 new); 32 are skipped by design because they would only repeat on the second screen size.
- **Lighthouse (mobile):** performance 99–100, accessibility 100, best practices 100. Welcome and product pages load 144 KB of JavaScript, the scanner page 148 KB.

## What was built

### Catalogue (P3)

- **Products with immutable versions (A3).**
  - Every save makes a new version. The database refuses to change or delete an old one.
  - Merged duplicates keep working links and barcodes.
  - Categories, with 16 starter categories for Nigerian packaged foods.
- **Label normalisation (H13/H14).** Values are entered exactly as printed; the server converts:
  - kJ to kcal (÷ 4.184).
  - Sodium to salt (× 2.5).
  - Per serving to per 100, using the serving size. With no serving size, nothing is scored.
  - A drink labelled per 100 g is treated as per 100 ml, with a note.
- **Plausibility checks (first pass of D2).** Flags saturated fat above fat, sugars above carbohydrate, more than 100 g of nutrients per 100 g, more than 900 kcal per 100, and calories that don't match the macronutrients. A flagged product can't be published as verified.
- **Open Food Facts (D4/D5).**
  - Barcodes we don't have are looked up there (4 s timeout, a generic User-Agent, no personal data sent).
  - Imported products are labelled "Open Food Facts" and kept unverified, never offered as an alternative, and hidden from search engines.
  - Every page using their data credits them under the Open Database Licence.
  - Barcodes Open Food Facts doesn't have are not asked about again for 24 hours.
- **Search (F7/B5).** By name, brand or barcode, with a category filter:
  - Typos are tolerated using Postgres trigram matching ("chiken noodels" finds "Chicken Instant Noodles").
  - Results update as you type, and the form still works without JavaScript.
  - Each result shows its source: Verified, Open Food Facts or Unverified.
  - There are "no results" and "search unavailable" messages.
- **Barcode scanner (W3/W4).**
  - Uses the browser's built-in detector where there is one (Chrome on Android), and otherwise the ZXing decoder (WebAssembly). The decoder is served from our own site, loaded only when needed, and cached for a week.
  - "Upload a photo of the barcode" and "type the barcode" are always shown. Typed barcodes are check-digit validated, so one wrong digit is caught before any lookup.
  - Camera-permission help is written for each platform.
  - WhatsApp, Instagram, Facebook and TikTok's built-in browsers are detected, with an "Open in Chrome" link on Android.
  - Camera frames never leave the phone.
- **Not-found rate (D8).** Lookups are counted per day (found, via Open Food Facts, not found, mistyped) with no user ids. The admin dashboard shows the 7-day not-found rate against the 35% beta gate.
- **Catalogue editor (A2/A3)** at `/admin`, for staff with fresh two-step verification:
  - Create, edit, version history, merge (admin), categories (admin), and CSV import for the seeding sprint.
  - **Four-eyes rule:** changes to ingredients, "may contain", category, food/drink, any value that moves a traffic-light band, or marking a product verified wait for a *different* reviewer. A name typo fix goes live at once.
  - The database itself refuses self-approval.
  - Stale edits are refused: two people can't overwrite each other.

### Assessment and decisions (P4)

- **Scans are real actions.**
  - Scanning, uploading a photo, typing a barcode, picking a search result and "Re-check" each create a scan.
  - Viewing a page never does, which closes Phase 2's gap 3.
  - Each scan stores an **encrypted snapshot** of the result as it was shown.
- **Result page (F8).** It shows:
  - The status and score, with evidence lines.
  - **How sure the product match is:** "Exact barcode match" only for our own data; otherwise "check the pack".
  - Data completeness, the source badge, nutrition per 100 g/ml with bands and conversion notes, highlighted ingredients and "may contain".
  - **Share**, which always shares the public page and never the personal result (W2).
- **Stored results open as they were (F15, pulled forward from P6).** If the product data, the rules or the person's health needs changed since, the page says which and offers "Re-check with today's data".
- **Cache keys (H16).** Results are cached by product version, rules version and a keyed hash of the health profile, so a changed allergy or reformulation can never serve a stale result. The hash can't be reversed to reveal the profile.
- **Alternatives (F10):** same category, verified, pass allergy, intolerance and "may contain" checks, 10+ points better, ranked by score only, with reasons ("90% less salt per 100 g"). Each links to Compare.
- **Compare (F12/B4):**
  - The person picks both products; the picker lists the same category first, with search.
  - Values are per 100 g/ml, the lower value is in bold (and announced to screen readers), and there is no overall winner.
  - A food compared with a drink gets a note, and a category with only one product has its own message.
- **Ingredient parser (H4):** nested brackets are flattened for matching ("Seasoning (salt, shrimp powder (shrimp…))"), "Allergy advice:" lines are read, and percentages are removed.
- **Lexicon expansion (H2/H5), rules version `2026.11.2`:**
  - Technical names and E-numbers (caseinate, lactalbumin, E1105 for egg, E426 for soy), in any spelling ("E 1105", "E-1105").
  - More Nigerian names (local-language words for fish, groundnut, cheese and tofu, such as eja, epa, gyada, wara and awara).
  - A new **"possible source"** list: lecithin, E322, oats and custard powder give **Caution**, not Not suitable.
  - Sunflower lecithin, tiger nut, kola nut and dairy-free products are excluded.
- **Severe allergies (H18):** every Not suitable and Caution result says to check the pack and links to the new `/help/allergies` page.

### Also fixed during these phases

- The first database request after a restart took over 5 s (embedded database start-up, migration and seed). The server now opens the database at boot.
- Merged products' old barcodes now follow the merge.
- **Unit tests failed at random on Windows.** VS Code opens terminals as `c:\…`. Vitest 4.1 then loaded its runner twice (`c:/…` and `C:/…`), and every test file failed with "Cannot read properties of undefined (reading 'config')". The test scripts now start Vitest through `scripts/vitest.mjs`, which normalises the drive letter first. This doesn't affect CI on Linux.

## Decisions taken

- **Guest and signed-in pages are separate.** Public pages can't read the session (W2), so:
  - Guests use `/browse` and `/browse/scan`, which link to public product pages that search engines can crawl.
  - Signed-in people use `/search` and `/scan`, where picking a result stores it.
  - `/compare` is public: it shows nutrition only.
- **CDN caching for `/p/*`: not yet.** See [decision 0002](decisions/0002-public-product-pages-stay-dynamic.md).

## Known gaps carried forward

1. **Verified products (300+ for this phase, 500 for launch):** the seeding sprint needs reviewers photographing and entering packs. Use `/admin/import`, then approve as a second reviewer.
2. **Real-device testing:** the scanner is tested end to end in desktop Chromium, including decoding a photographed barcode. It still needs checking on real phones: iPhone Safari camera, low-end Android (Tecno, Infinix, itel), and inside WhatsApp and Instagram.
3. **The decoder is about 1 MB** (WebAssembly). It's only fetched by browsers without a built-in detector (iPhone, desktop), and only when someone taps scan or uploads a photo. Measure its effect on slow mobile data in Phase 7.
4. **Open Food Facts data is never refreshed after import.** Add a 30-day refresh that creates a new version if the data changed.
5. **ODbL share-alike:** get legal advice before mixing Open Food Facts data into the verified catalogue (policy, D5).
6. **A barcode can only be set when a product is created** (or moved by a merge). Add a guarded "change barcode" action.
7. **Seeded demo and Open Food Facts versions skip four-eyes** (they have no creator). That's by design: neither can become verified without a reviewed version. It is documented in the migration.
8. **The review queue for user submissions and reports (A1)** is Phase 5; the dashboard lists catalogue edits waiting for approval.
9. **Carried over from Phase 2:**
   - Provider accounts.
   - No git repository.
   - No error-monitoring service.
   - No `HEALTH_DATA_KEY` rotation tool. Scan snapshots are now encrypted with it too, which raises its importance.
   - Email bounces aren't handled.
   - Native-speaker and dietitian review of the lexicons, including the new words.

---

# What's next: Phase 5, submissions and review (plan weeks 10–15)

1. **Submit a product (F16):** three photos (front, ingredients, nutrition), automatic text reading (OCR worker) with low-confidence fields flagged, and "My submissions" with resubmit when a fix is requested.
2. **Report a problem (F17):** "label differs", "wrong nutrition", "allergen missing", with an optional photo.
3. **Review queue (A1):** claim and lock an item, show each photo beside its field, check for duplicates (D6), and approve, ask for a fix or reject with a reason. It builds on the four-eyes editor from this phase.
4. **Photo storage and moderation (S3):** private object storage, signed URLs, stripped image metadata, and a CSP image origin.
5. **Plausibility checks, second pass (D2):** compare against the category's typical values.
6. **Rules and lexicon editor with impact preview (A4):** "this change moves 14 products to Caution", published as a new rules version.
7. **Submitter reputation and abuse limits (S1/S2).**
