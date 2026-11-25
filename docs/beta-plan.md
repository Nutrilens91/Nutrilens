# Closed beta plan: Lagos and Abuja

**DRAFT.** Numbers below are proposals for the team to confirm. Plan reference:
[IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md) §6, row P8.

## Goal

Prove the six launch gates with real shoppers before the public launch, especially the two that
only real use can measure: **not-found rate under 35%** and **median review turnaround under 48 h**.

## Preconditions (do not invite anyone until these hold)

- No open critical or high security findings (`/admin/launch`).
- Dietitian sign-off recorded for the live rules version.
- DPIA signed off and the privacy policy no longer marked draft (beta users are real data subjects).
- Restore drill passed in the last 90 days.
- Two reviewers with MFA, so submissions can get their second approval.

## Cohort

| | Lagos | Abuja | Total |
| --- | --- | --- | --- |
| Shoppers | 120 | 80 | 200 |
| With a health need set (allergy, diabetes, hypertension, weight) | at least 60 | at least 40 | at least 100 |
| Reviewers (staff) | 2 | 1 | 3 |

Recruitment: dietitian and clinic partners, diabetes and allergy support groups, and staff
networks. Adults (18+) only, as the app enforces. Mix of Android (most) and iPhone, including
low-end Android phones on 3G.

## Invite-only switch

Set `BETA_INVITE_CODES` on the server to comma-separated cohort codes (8+ characters each), e.g.
`LAG-2026-A7Q3,ABJ-2026-K2M9`. While it is set:

- the sign-up page shows an "Invite code" field and the server refuses new email accounts
  without a valid code (`signup.invite_refused` is counted);
- new accounts by phone number are refused (phone sign-in has no invite field);
- existing accounts always sign in; guests can still browse public pages.

Codes name a cohort, not a person, and are never stored with the account. Rotate a code by
editing the variable and restarting. Unset the variable to open sign-up at launch.

## Feedback

- A short in-person or WhatsApp onboarding call per group, then a group channel per city run
  by staff (no health details asked for in the group; people can message staff privately).
- "Report a problem" on product pages feeds the review queue as usual.
- Two short surveys: end of week 1 and end of week 4. No health data collected in the survey
  tool.

## Success metrics (read from `/admin/launch`)

| Metric | Target |
| --- | --- |
| Not-found rate, last 14 days (≥ 100 lookups) | < 35% |
| Median review turnaround, last 30 days | < 48 h |
| Verified SKUs | ≥ 500 |
| Onboarding completion (`onboarding.completed` ÷ `signup.requested`) | ≥ 60% (watch only) |
| Lookups per active week (`scan.method.*`) | trend up (watch only) |

## Duration

Four weeks minimum, and at least 14 days after the not-found rate first reads under 35%.

## Stop or roll back if

- A safety-relevant wrong result: a product shown as Suitable for someone it isn't safe for
  (for example, a missed allergen). Pause scanning for that product immediately, fix the data
  or rule, notify affected users through the alerts system, and review with the dietitian
  before resuming.
- Any personal-data breach or suspected breach: follow the breach process in
  [compliance/ndpc-checklist.md](compliance/ndpc-checklist.md) (72-hour NDPC notification).
- A critical or high security finding.
- Error rate or performance far outside the load-test thresholds for more than a day.

## Exit

All six launch gates met on `/admin/launch` and `npm run launch:check -w @nutrilens/web`
exits 0, then unset `BETA_INVITE_CODES` for public launch.
