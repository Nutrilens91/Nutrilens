# Security findings register

Internal findings from the Phase 8 review and the system audit of 2026-11-16, before the external
penetration test. The external firm's findings are added here too, with their report id.
The launch gate "No open critical or high security findings" is signed off on `/admin/launch`
only when the **Open** table has no critical or high rows.

Severity: critical / high / medium / low (impact × likelihood, CVSS-style judgement).

## Open

| ID | Severity | Finding | Where | Fix |
| --- | --- | --- | --- | --- |
| — | — | No open internal findings. The external penetration test adds its findings here. | | |

## Fixed

| ID | Severity | Finding | Fix (date) |
| --- | --- | --- | --- |
| X-01 | High | Phone OTP attempt cap was read then written: parallel guesses each saw "0 attempts". | Attempt counted atomically before comparing; code single-use under a race (2026-11-16, `auth.ts`). |
| X-02 | Medium | Account deletion left uploaded photo files in storage. | Files deleted with the rows (2026-11-16, `dal.ts`). |
| X-03 | Medium | Data export omitted submissions and reports (P9). | Included, without reviewer ids (2026-11-16, `dal.ts`). |
| X-04 | Low | Approving from a stale page created an orphan pending product. | Status and revision checked first (2026-11-16, `review.ts`). |
| X-05 | Low | Crashed jobs were retried forever. | Marked failed after 5 attempts (2026-11-16, `jobs.ts`). |
| X-06 | Low | Beta invite switch had no field on the sign-up page, so enabling it would have locked out all new users. | Field shown while `BETA_INVITE_CODES` is set (2026-11-17). |
| X-07 | Low | `/privacy`, `/terms`, `/disclosure` were not in the public route list, so they were sent `private, no-store` and never saved for offline use. | Added to `route-policy.ts`, `sw-policy.ts` and `sw.js` (2026-11-17). |
| F-01 | High | "Delete my health data" and consent withdrawal kept stored results whose snapshots held health-derived text (P3). | Decision: keep history, drop the personal part. Every stored result is re-stored as a general result (same product data and time), the profile hash reset, and safety alerts deleted. `f01-health-delete.test.ts` checks nothing personal still decrypts (2026-11-17, `dal.ts`). |
| F-02 | Medium | Without `TRUST_PROXY`, every client shared one rate-limit bucket, unnoticed. | Production refuses to start unless `TRUST_PROXY` is `0` or `1` (or on Vercel) (2026-11-17, `config.ts`). |
| F-03 | Medium | With `TRUST_PROXY=1` the client-controlled leftmost `X-Forwarded-For` entry was used. | Entry added by our own proxy (`TRUST_PROXY_HOPS` from the right); on Vercel, `x-vercel-forwarded-for` (2026-11-17, `client-ip.ts`, `client-ip.test.ts`). |
| F-04 | Medium | `HEALTH_DATA_KEY` couldn't be rotated. | Keyring (`HEALTH_DATA_KEYS`), key ids in ciphertext (`v2:<id>:…`, `v1` read as k1), resumable re-encryption (`npm run data:rekey`), `--require-key` in the restore verifier (2026-11-17, `crypto.ts`, `rekey-core.ts`, `keyring.test.ts`). |
| F-05 | Low | Merging products left saved items and offers on the merged-away product. | Moved inside the merge transaction; a partner's clashing duplicate offer is deactivated (2026-11-17, `catalogue-admin.ts`, `findings-low.test.ts`). |
| F-06 | Low | Report photos never expired. | Deleted 30 days after the report is resolved or dismissed (2026-11-17, `submissions.ts`). |
| F-07 | Low | Stale photo replacement left orphan files; a rejected upload used a day's submission slot. Also found: on a stale page, `confirmSubmission` still committed the photo swap. | Revision claimed first and the transaction rolled back if stale; new files deleted on failure; photos replaced by slot, not by the ids the page saw; the slot is counted only after the photos pass (a looser attempts limit guards the processing) (2026-11-17, `submissions.ts`). |
| X-08 | Medium | Three admin pages (import, products, new product) relied on the admin layout alone for the staff check. | `requireStaff()` in each page (2026-11-17). |
| X-09 | Medium | `safeNext()` let `/<tab>/evil.example` through; browsers strip the tab and land on `//evil.example` (open redirect). | Control characters and backslashes refused (2026-11-17, `validate.ts`). |
| X-10 | Medium | Database error messages carry query parameters (emails, phone numbers) into the error log. | `redactErrorMessage()` on every logged error; stack traces logged as frames only (2026-11-17, `redact.ts`, `instrumentation.ts`). |

### Re-audit of 2026-11-23

| ID | Severity | Finding | Fix (date) |
| --- | --- | --- | --- |
| S-02 | Medium | Emails and phone numbers stayed in `auth_tokens` and `rate_limits` after account deletion, and neither table was ever purged. | Deleted with the account; a daily job removes expired tokens and rate-limit rows older than 40 days (2026-11-23, `dal.ts`, `worker.ts`). |
| S-03 | Medium | With `TRUST_PROXY=0` every client shared the per-IP sign-in, sign-up, reset and phone-code buckets, so one client could lock everyone out (F-02 was only made explicit). | Per-IP limits are skipped when there is no client address; per-email and per-phone limits still apply (2026-11-23, `auth.ts`). |
| S-05 | Low | Staff could open any submission photo without fresh two-step verification. | Staff access in `photoFor` needs `mfaFresh` (2026-11-23, `submissions.ts`). |
| S-06 | Low | A review decision could overwrite a submission withdrawn or edited between the reviewer's read and write. | Status and revision are in the UPDATE's condition (2026-11-23, `review.ts`). |
| S-07 | Low | TOTP replay check was read-then-write: the same code could verify two sessions at once. | One conditional update (2026-11-23, `auth.ts`). |
| S-09 | Low | X-10 was incomplete: raw job errors were stored in `jobs.last_error`, and the `Referer` header (reset and confirm tokens) was logged whole. | Both redacted (2026-11-23, `jobs.ts`, `redact.ts`). |
| S-10 | Low | AES-GCM decryption accepted truncated authentication tags; loose id patterns turned malformed ids into 500s. | 16-byte tags only; strict UUID patterns (2026-11-23, `crypto.ts`, `submissions.ts`, `review.ts`, `dal.ts`). |
| H-01 | High | A stored health profile that couldn't be decrypted or parsed was treated as "no needs": a general score for someone with an allergy. | Read leniently and marked unreadable; results say the allergy checks couldn't run (2026-11-23, `validate.ts`, `dal.ts`, `reassess.ts`). |
| S-04 | Low | Consent withdrawal and health-data deletion weren't atomic with a concurrent profile save or scan. | A per-person advisory lock inside each transaction; the save checks consent in the same transaction, and a personal result isn't stored once the profile is gone (2026-11-23, `dal.ts`). |
| S-08 | Low | Consent and a health profile could be recorded through the API before the 18+ confirmation; guest merge and reports skipped the onboarding check. | `grantConsent` and `saveMyNeeds` need the 18+ confirmation; both routes need onboarding (2026-11-23, `dal.ts`, `api/me/guest-merge`, `api/reports`). |
| S-11 | Low | Sign-up took longer for a new email than for a registered one. | The password is hashed before the lookup in both cases (2026-11-23, `auth.ts`). |
| S-12 | Low | Without `TERMII_API_KEY`, production wrote phone codes to the outbox table in plain text. | In production no code is stored without an SMS provider; `sms.not_configured` is audited (2026-11-23, `ops.ts`). |
| S-13 | Low | An upload ticket's single-use record was a rate-limit window that could roll over. | An insert-once row (2026-11-23, `uploads.ts`). |
| S-01 | Medium | Sign-up carried the chosen password in the email-confirmation token: someone signing up with a victim's address after the victim could set the password of the account the victim then confirmed. | Sign-up takes only the email; the password is chosen on the confirm page, checked before the link is used up (2026-11-23, `auth.ts`, `/verify-email`, `e2e/accounts.spec.ts`). |

## Automated coverage

- `apps/web/src/server/phase8-security.test.ts` and `security.test.ts`: unit and integration checks.
- `apps/web/e2e/phase8-authz.spec.ts`: enumerates every route under `src/app/api` and `src/app/go`
  from the filesystem and checks that unauthenticated and wrong-user requests are refused and
  cross-site POSTs are blocked, so new routes are covered automatically.
- `apps/web/e2e/security.spec.ts`: cache headers, public pages identical for everyone (W2), CSP.
