# Data Protection Impact Assessment (DPIA)

**DRAFT: for review by the Data Protection Officer and counsel. Not legal advice.**
Prepared under the Nigeria Data Protection Act 2023 (NDPA) and the NDPC's guidance, from what the
code actually stores as of 2026-11-17. Items in [square brackets] are facts only the company can
supply. Sign-off is recorded on `/admin/launch` (gate "DPIA complete and privacy policy live").

| | |
| --- | --- |
| Controller | [Company legal name], [registered address], RC [number] |
| DPO | [Name, contact] |
| Version / date | 0.1 draft, 2026-11-17 |
| Reviewed by | [DPO], [counsel], [engineering lead] |

## 1. Why a DPIA is needed

NutriLens processes **sensitive personal data** (health conditions, allergies, dietary goals) to
personalise food ratings, at scale, using a new technology (automated assessment of products
against a person's health needs). The NDPA requires an assessment where processing is likely to
result in high risk to data subjects.

## 2. Description of processing

**Purpose.** Tell a shopper whether a packaged food suits their stated health needs, suggest
alternatives, keep a history and optional consumption log, and alert them if a product they
saved or ate is re-assessed as unsuitable.

**Data subjects.** Adults (18+, enforced at onboarding) in Nigeria; staff reviewers and admins.
Guests can browse without an account; nothing personal is stored for them on the server.

**Lawful basis.** Explicit consent for health data (unticked by default; withdrawable at any time,
which deletes the health profile). Contract for the account itself. Legitimate interest for
security logs and fraud prevention. [Counsel to confirm.]

### Data inventory

| Data | Table / place | Protection | Retention |
| --- | --- | --- | --- |
| Email and/or phone, password hash | `users` | Password hashed with scrypt (salted, memory-hard); email/phone stored in clear for login | Until account deletion |
| Consent records (policy version, time) | `consents` | Row-level security (owner only) | Life of account, plus [period] as proof of consent [counsel] |
| Health profile (conditions, allergies, goals) | `health_profiles` | AES-256-GCM field encryption bound to the user id; RLS owner only; never shown to reviewers | Until withdrawal, health-data deletion or account deletion |
| Personal results (scan snapshots) | `scans` | Encrypted snapshot bound to the user; RLS | Until account deletion. Re-stored as general (non-personal) results when health data is deleted or consent withdrawn (finding F-01, fixed 2026-11-17). |
| Consumption log (what, how much, when) | `consumption_logs` | RLS; nutrients computed server-side | Until the person deletes entries or the account |
| Saved products, notifications | `saved_products`, `notifications` | RLS | Until deleted / account deletion |
| Submissions and photos (packaging only) | `submissions`, `photos`, object storage | RLS; staff access for review | Rejected/withdrawn: photos deleted after 30 days. Approved: [period] |
| Reports about products | `reports` | RLS; staff access | [period] |
| Sessions (id, user agent, expiry) | `sessions` | Signed cookie, revocable | 14 days, or until sign-out |
| One-time codes and links | `auth_tokens` | Hashed | Minutes to hours; single use |
| Audit log (staff and security actions) | `audit_log`, daily CSV export | Append-only; no health data | [period, e.g. 2 years] |
| Rate-limit counters | `rate_limits` | Keyed by IP or identifier | Window length (minutes) |
| Analytics | `analytics_daily` | Counters only: day, event, count. No identifiers | Not personal data |
| Recommendation events (which options were shown, position, opened / compared / saved / logged; a feature vector that includes the person's declared conditions as flags) | `rec_events` | Separate explicit opt-in (`recommendation_training`), never pre-ticked; RLS owner only; feature vector AES-256-GCM encrypted and bound to the user; the recommender service's database roles cannot read it | Until the person withdraws either consent, deletes health data, the scan or the account: deleted at once. Training exports: pseudonymised, rare condition combinations (fewer than 5 people) dropped; deleted when the model is trained [set a maximum, e.g. 30 days] |
| Staff judgments of options | `rec_judgments` | Staff ids and catalogue ids only; audit profiles, never a real person's | Kept as training labels |
| On the person's phone | Cache Storage, IndexedDB | Recent results (20, 7 days) and queued logs, deleted on sign-out (decision 0003) | 7 days max |

### Recipients and processors

| Processor | Data sent | Purpose | Location / transfer basis |
| --- | --- | --- | --- |
| Hosting: [provider] | Everything above (encrypted fields stay encrypted) | Run the service | [region]; [transfer safeguard] |
| Database: [Neon / Supabase] | Database | Storage, backups | [region]; [safeguard] |
| Object storage: [provider] | Packaging photos, audit exports | Storage | [region] |
| Anthropic | **Packaging photos only** from submissions, no account or health data | Read label text (suggestions a person confirms) | USA; [safeguard: contract clauses / adequacy] |
| Resend | Email address, message text (sign-in links, notifications; never names a condition, allergy or product in alerts) | Email delivery | USA; [safeguard] |
| Termii | Phone number, one-time code | SMS delivery | Nigeria [confirm] |
| Cloudflare Turnstile | IP address, browser signals at sign-up/sign-in | Bot protection | Global; [safeguard] |
| Open Food Facts | Barcode, or the typed search words when our catalogue has few matches; never a user, session or IP | Product lookups and name search | France (open database) |
| Partner shops | Nothing personal; `/go/` redirects count clicks without identifiers | Offers | n/a |

## 3. Necessity and proportionality

- Health data is the core of the service; without it only general ratings are shown, and that
  option is always offered (the guest path, and "Not now" at consent).
- Minimisation: only the needs that change a rating are stored; no medical records, diagnoses
  documents or free-text health notes.
- Analytics are counters with no identifiers and no events named after results (docs/analytics.md).
- Data subject rights implemented in the app: access/portability (JSON export, CSV of the log),
  rectification (edit profile), erasure (delete health data; delete account, including photos),
  withdrawal of consent (deletes the health profile), objection to email (switch on Profile).

## 4. Risks and measures

| Risk to people | Likelihood / severity | Measures in place | Residual |
| --- | --- | --- | --- |
| Breach exposes health conditions | Possible / high | Field encryption, RLS, staff never see profiles, key kept outside the database, MFA for staff, pentest | Medium until key rotation exists (F-04) |
| Wrong rating causes harm (e.g. missed allergen) | Possible / high | Dietitian sign-off of each rules version, four-eyes review of safety fields, "not medical advice" notice, nightly re-assessment and alerts | Medium; monitored in beta |
| Someone else on a shared phone sees results | Likely / medium | No personal pages cached except recent results; all wiped on sign-out | Low |
| Health data inferred from other data (logs, notifications, emails) | Possible / medium | Alerts and emails don't name the condition or product; logs never contain health data | Low |
| Health-derived results kept after the person deletes health data | Unlikely / medium | Stored results re-stored as general ratings and safety alerts deleted on health-data deletion or withdrawal; tested (F-01) | Low |
| Cross-border transfer without safeguards | Possible / medium | Processor list above | [Counsel to confirm safeguards] |
| Deleted data survives in backups | Certain / low | 30-day backup retention, stated in the privacy policy; re-delete after any restore (restore-drill runbook) | Low |
| Children using the service | Possible / medium | 18+ confirmation at onboarding | Low |
| A ranking model offers something unsafe for the person | Unlikely / high | A model only orders products the rules engine already allowed; anything else is dropped before display; audit with `--ranker ml` before release; `RECOMMENDER=rules` switches it off | Low |
| Recommendation events reveal a person's conditions (in the database or in a training export) | Possible / high | Separate opt-in; encrypted feature vectors; owner-only rows; allergies and avoid-words never stored as features; export drops ids, time of day and condition combinations shared by fewer than 5 people; exports kept off shared storage and deleted after training | Medium until an export retention period is set and enforced |
| A person withdraws but stays in a model or an old export | Possible / medium | Rows deleted at once; exports are short-lived; [decide: retrain without them at the next scheduled training] | [DPO to decide] |
| Health conditions sent to the recommender service | Certain / low | The request carries condition flags and product numbers only: no user id, email, session or allergy; the service logs no request bodies; bearer secret over TLS | Low. If the service runs with another provider, add it to the processor list |

## 5. Actions before launch

- [x] Fix F-01 (de-personalise scans on health-data deletion), 2026-11-17. DPO to confirm the approach.
- [ ] Fill in processors, regions and transfer safeguards; sign data processing agreements.
- [ ] Set and implement retention periods marked [period].
- [ ] Publish the privacy policy (`/privacy`, status `final` in `src/lib/legal.ts`).
- [ ] DPO and counsel sign-off; record it on `/admin/launch`.
- [ ] Review this DPIA again before adding new conditions, family profiles or local languages (v1.1).
- [ ] Before `RECOMMENDER` is set to `ml` or `ab`, or anyone is asked for the recommendation opt-in: DPO to review the rows above, set the export retention period, decide what withdrawal means for a model already trained, and add the opt-in to the published privacy policy.

## 6. Sign-off

| Role | Name | Decision | Date |
| --- | --- | --- | --- |
| DPO | | | |
| Counsel | | | |
| Engineering lead | | | |
