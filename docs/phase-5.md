# Phase 5: Submissions and review

Completed 2026-11-16. Plan reference: [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md) §6, row P5.

## Exit criterion

| Criterion | Result |
| --- | --- |
| A photo submission reaches Verified with two approvals on safety fields; every action appears in the audit log | **Pass** (`e2e/review.spec.ts`, "EXIT"). |

The "EXIT" test walks through the whole path:
1. A shopper sends three photos.
2. The label is read in the background, and the misread sugar value is flagged on its own field.
3. The shopper corrects it, picks a category and sends it.
4. Reviewer A claims it, checks the fields against the photos and approves it. That creates the product, still hidden from the public.
5. Reviewer B approves the safety fields, and the product goes public as Verified.
6. The audit log shows each step: `submission.created`, `submission.label_read`, `submission.confirmed`, `submission.claimed`, `submission.approved`, `catalogue.version_proposed` and `catalogue.version_approved`.

**Totals:**
- **Unit tests:** 205, all passing (rules 101, web 85, db 19).
- **End-to-end tests:** 40, all passing (4 new); 36 are skipped by design because they would only repeat on the second screen size.
- **Lighthouse:** see "Performance budget" below.

## What was built

**Submit a product (F16)**
- **Where it starts:** "Send us photos of it" on every "not found" page, or `/submit`.
- **The photos:** front, ingredients and nutrition table. With JavaScript, they are shrunk on the phone before upload (about 300 KB instead of about 4 MB each); without it, the plain form still works.
- **Label reading:** the text is read in the background, and the shopper then checks each field. Fields that are hard to read, implausible, or unusual for the category are highlighted, each with its reason.
- **Categories:** shoppers may answer "not sure"; a reviewer must set the category before approval (D7).
- **"My submissions"** (`/submissions`) shows a plain-language status, and the reviewer's message when a fix is requested or the product is rejected.
- **Changes after sending:** shoppers can replace a photo, resubmit after a fix request, or withdraw. Emails go out on approval, fix requests and rejections.
- **While a product is pending,** only its submitter sees it, marked "not checked by NutriLens yet, so it isn't scored for you" (D3).

**Report a problem (F17).**
- **Choices:** label differs, wrong nutrition, allergen missing, or something else, with an optional photo. It's linked from every product and result page.
- **Allergen reports** are marked "Safety" and go to the front of the queue.
- **The outcome:** the reporter sees what was done in "My submissions".

**Reading the label (OCR)**
- **Providers:**
  - `anthropic`: Claude (`claude-opus-5-5`) reads the three photos and returns each field with a confidence, as structured JSON. Refusal fallbacks are on, so a request the model declines is retried on Anthropic's recommended fallback model.
  - `fixture`: fixed results for tests.
  - `none` (the default): shoppers type the fields themselves.
- **It's only a suggestion:** whatever the reader returns, the shopper confirms every field and a reviewer checks it against the photos.
- **What leaves the server:** only packaging photos go to the provider; never health data.

**Plausibility checks (D2).** Each check flags the field it applies to:
- Anything over 100 g per 100 g.
- Saturated fat above fat, and sugars above carbohydrate.
- Salt that isn't about 2.5 × sodium, and kJ that isn't about 4.184 × kcal.
- Energy more than 15% away from what fat, carbohydrate and protein add up to.
- A missing serving size when values are per serving.
- Values far from other verified products in the same category, which catches decimal slips such as 1.2 read as 12.

**Duplicate checks (D6).** We already have the barcode → the shopper is offered "report a problem" instead. Otherwise the reviewer sees:
- similar name + brand (+ same pack size) in the catalogue;
- other open submissions with the same barcode.

The reviewer can mark it a duplicate of an existing product, and the existing merge tool keeps the redirects.

**Photo safety (S3)**
- **Checks:** only JPEG, PNG or WebP, detected from the bytes themselves, with size and pixel limits.
- **Re-encoding:** every photo is turned into WebP, which drops all metadata, including GPS location and the phone model (tested). It's also rotated upright.
- **Storage:** a private bucket (S3 or Cloudflare R2) in production, a local folder in development.
- **Access:** photos are served only through `/api/photos/[id]` to their owner and to staff, never cached. Anyone else gets a 404.
- **Removal:** reviewers can remove an inappropriate photo, and the file is deleted immediately.
- **Retention:** photos of rejected, withdrawn and duplicate submissions are deleted after 30 days, by a daily job.

**Review queue (A1).** `/admin/queue`:
- **Order:** allergen reports first, then submissions ordered by the submitter's approval record and then by age.
- **Claim/lock (S4):** 30 minutes. A stale page is refused (revision check), so two reviewers can't overwrite each other.
- **The review page:**
  - Photos sit beside editable fields, with the flags shown.
  - Duplicate candidates are listed, along with the submitter's record.
  - Actions: approve, ask for a fix, mark as duplicate, reject (a reason is required, and the submitter sees it), or release without deciding.
- **Approving** creates the product, proposed as verified. A **different** reviewer must approve it before it's public: the four-eyes rule from Phase 3, enforced by the app and by a database trigger.

**Abuse limits (S1/S2)**
- **Daily limit:** 10 submissions a day. It rises to 20 for a good record (80%+ approved) and falls to 2 for a poor one (under 30%), once 5 have been decided.
- **Suspension:** admins can stop an account from submitting.
- **Conflict of interest:** nobody can review their own submission or report, or approve a product they submitted.

**Rules and lexicon editor (A4).** `/admin/rules`:
- **What can be edited:**
  - allergen word lists (contains / possible / exclusions, one per line);
  - thresholds, weights, the red cap and the alternatives settings.
- **Validation is strict.** Allergens can't be removed, a word can't be both a term and an exclusion, odd characters are refused, and thresholds must be ordered.
- **Impact preview:** each draft is checked against every live product, per health need: "sesame: 3 products change (3 stricter)", with examples. Changes that make results looser are called out.
- **Publishing needs a second admin,** enforced by the database too. Published versions can't change or be deleted.
- **Rollout:** the live rules come from the database. New results use a new version within 30 seconds, and stored results say "NutriLens's rules were updated" (tested end to end).

**Audit log (A7/S6)**
- **Viewer:** `/admin/audit`, filterable.
- **Already in place:** the log has been append-only since Phase 2.
- **New this phase:** a nightly job copies the previous day's log to storage as CSV, so restoring a database can't erase history.
- **Coverage:** every action in this phase is logged.

**Row-level security for the new tables (W9).** Submissions, reports and photos are visible only:
- to their owner;
- to a session whose id Postgres confirms is a reviewer or admin. An ordinary user's id passed as "staff" sees nothing (tested).
- to background jobs, which run in a separate system mode.

**Background jobs.** The queue lives in Postgres:
- Jobs are claimed with `FOR UPDATE SKIP LOCKED`, so no job runs twice.
- Retries back off, and a failed job is kept for someone to look at.
- There are daily jobs (photo retention, audit export).
- It runs inside the web server by default (`JOBS_INLINE`). A separate worker can take over later without changes.

## Deviations from the plan

- **No separate `apps/worker` or pg-boss.** pg-boss needs a full Postgres server, and the dev and test database is embedded. A small Postgres-backed queue does the same job and works in both. Splitting the worker into its own process later is a deployment change, not a code change.
- **No automated image moderation yet.** Every photo is seen by a reviewer, who can remove it, and uploads are re-encoded and stripped. An automated vendor (e.g. AWS Rekognition or Google SafeSearch) still needs choosing; the photo table already has a `moderation` column for it.
- **Rules editing is limited to admins.** Reviewers can view the rules but not change them.

## Also fixed during this phase

- **Daily jobs would have re-run every 5 seconds once finished,** because the duplicate guard only covered queued and running jobs. Daily jobs now check for any earlier run on the same day.

## Performance budget

Lighthouse in this session couldn't give a clean measurement because the machine was under load. Total blocking time came out at 300–500 ms on every page, over the 200 ms budget. That includes the welcome page, whose JavaScript is byte-for-byte the same as in Phase 4 (144 KB), when it measured about 85 ms. The new background job loop isn't the cause:
- With the loop off (`JOBS_INLINE=0`), blocking time was 265–498 ms.
- With it on, blocking time was 96–431 ms, and most runs were under 200 ms.

The same page swings by more than 200 ms from one run to the next, which is machine noise.

Everything else passed: accessibility 100, best practices 100, and the largest content appearing in about 0.93 s. JavaScript is 144–149 KB. CI runs on a quiet machine and is the source of truth; re-run `lhci` there before relying on these numbers.

## What you need to set up

| What | Settings | Notes |
| --- | --- | --- |
| Photo storage (private bucket) | `STORAGE_DRIVER=s3`, `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT` (for R2), `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | **Required in production** (the server refuses to start without it). Keep the bucket private; nothing is served from it directly. |
| Label reading | `OCR_PROVIDER=anthropic`, `ANTHROPIC_API_KEY` | Optional. Without it, shoppers type the fields themselves. Add the provider to your privacy policy and DPIA (packaging photos only). |
| Image moderation vendor | none yet | A decision for the team (see deviations). |

## Known gaps carried forward

1. **Notifications** are email only. The in-app inbox and push are Phase 6 (F18).
2. **Reporters aren't emailed** when their report is resolved; it shows in "My submissions".
3. **Re-assessment after a rules change** isn't automatic yet. Stored results say the rules changed, and the nightly re-assessment and safety alerts are Phase 6 (H15).
4. **Audit exports go to the same storage as photos.** For real separation, point them at a write-once (object-lock) bucket. That's a Phase 8 hardening item.
5. **Carried over:**
   - Real-device scanner testing.
   - Seeding 300–500 verified products, which this phase's submit and review flow now speeds up.
   - Provider accounts.
   - A git repository.
   - An error-monitoring service.
   - A rotation tool for `HEALTH_DATA_KEY`.
   - Native-speaker and dietitian review. Use the new rules editor's impact preview for the dietitian sign-off.

---

# What's next: Phase 6, logging, history, offers, alerts (plan weeks 13–17)

1. **Consumption log (F13):**
   - Mark each scan as eaten or not eaten.
   - A quantity stepper based on the real pack size.
   - Estimated sugar, salt and calories; entries can be edited or deleted.
2. **Insights (F14):** 7- and 30-day totals, marked as lower bounds when data is missing, with a CSV export.
3. **History and saved (F15, B1/B2):** a full history list and a saved list, built on the stored results from Phase 4.
4. **Partner offers (F11, C2–C4, D9):**
   - Partner records, price import with an "as of" date, and offers older than 14 days hidden.
   - A disclosure sheet, and a `/go/[offerId]` redirect that only follows stored URLs.
   - Offers are joined *after* ranking.
5. **Notifications (F18):** an in-app inbox and email, covering submission decisions and safety alerts.
6. **Nightly re-assessment and safety alerts (H15):** when a rules or product change makes a saved or recently eaten product Not suitable or Caution, the affected people are told.
