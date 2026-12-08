# Learned ordering of options (the recommender)

What a model may and may not do in NutriLens, how it is wired, how to turn it on and how to
turn it off. Rules of the engine itself: [recommendation-algorithm.md](recommendation-algorithm.md).
The Python side: [services/recommender/README.md](../services/recommender/README.md).

## Three rules that don't bend

1. **The rules engine decides what may be offered.** `eligible()` in
   [packages/rules/src/alternatives.ts](../packages/rules/src/alternatives.ts) is the only place a
   product becomes an option. A model only changes the *order* of that list. `present()` drops
   anything that isn't in it, whatever order it is handed.
2. **The rules stay in TypeScript.** Nothing in `packages/rules` is ported to Python. The service
   never sees ingredients, allergens or a person's sensitivities: it gets numbers the app computed.
3. **The app never depends on the service.** With `RECOMMENDER` unset, or the service slow, down
   or wrong, a result is exactly what the rule sort gives.

## The flow

```
candidates (category, plus learned neighbours above the floor)
  -> eligible()        packages/rules: who may be offered, and why not
  -> orderEligible()   apps/web/src/server/recommender.ts: rule sort, or the service's order
  -> present()         packages/rules: tiers, reasons, limits; drops anything not eligible
```

- `recommend()` is the three in a row with the rule sort, and is what runs when `RECOMMENDER`
  is `rules`.
- The service's answer is used only if it names exactly the candidates it was sent, each once.
  Otherwise the rule order is used and a `rec.fallback.*` counter goes up.
- At most 100 candidates are sent; any beyond keep the rule order after them.
- After five failures in a row the service is left alone for 30 seconds.
- Near matches and swaps are always in rule order.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `RECOMMENDER` | `rules` | `rules`, `ml`, or `ab` (signed-in people split in two by a hash of their id; guests get the rules). |
| `RECOMMENDER_URL` | none | Base URL of the service. Must be https, or localhost. |
| `RECOMMENDER_SECRET` | none | Shared secret, 32+ characters, sent as a bearer token. |
| `RECOMMENDER_TIMEOUT_MS` | `300` | 50 to 2000. Past it, the rule order is used. |
| `RECOMMENDER_MIN_SIMILARITY` | unset | The similarity a neighbour from *another category* must reach to be a candidate. Unset: candidates stay in the category. Choose it from the staff judgments (the lowest similarity at which graded pairs are mostly "Fair swap" or better); there is no safe default. |

In production the app refuses to start with `ml` or `ab` and a missing or weak URL or secret.

## Features

[apps/web/src/server/rec-features.ts](../apps/web/src/server/rec-features.ts) builds the one
feature vector used for serving, for stored events and for the training export.
`services/recommender/feature-names.json` is generated from it
(`npm run rec:export -w @nutrilens/web -- --feature-names`); a test on each side fails when the
two differ, and the service answers 422 to a request whose names differ.

- The person appears only as their declared **conditions** (one flag each). Allergies and
  avoid-words are never features: the gate handles them, and they are too identifying.
- Catalogue-level numbers: similarity (`product_neighbours`), 30-day lookups, and how many people
  saved a product, used only from three people up.
- No offer, price or partner can become a feature. ESLint stops the four recommender modules
  importing them (integrity rule C1).

## Reasons on the page

A model returns feature *names*, never text. [apps/web/src/lib/rec-reasons.ts](../apps/web/src/lib/rec-reasons.ts)
maps five of them to fixed sentences, and shows one only when the fact it states is true in the
product data. At most one is added, after the rule-based reasons, which are never replaced.

## Data the Python side can reach

Migration `0022_recommender` creates two database roles:

| Role | Can read | Can write |
| --- | --- | --- |
| `nutrilens_rec_ro` (service) | products, versions, categories, `product_neighbours`, `rec_models` | nothing |
| `nutrilens_rec_jobs` (nightly, training) | the same | `product_neighbours`, `rec_models` |

Neither can read users, profiles, scans, saved products, logs or `rec_events`. Set a password
for each when you create the connection strings; the migration creates them without one.

## Judgments

`/admin/judgments` (Grade options). For one of the 13 audit profiles and a scanned product,
staff grade each candidate from 0 (not a swap) to 3 (good swap).

- Only candidates the rules engine allows are shown or accepted.
- The rule score and rule order are hidden; candidates come in an order fixed per rater.
- About one judgment in ten is a pair another rater graded; the page shows the agreement.
- Target before training a ranker: 1,200 judgments.

## Recommendation events (personal data)

Stored only for a signed-in person who ticked **"Use my activity to improve recommendations"**
on their profile: a separate consent (`recommendation_training`), never pre-ticked.

- `rec_events`: which options a stored result showed, in what position, and whether the person
  then opened, compared, saved or logged one. Each "shown" row carries its feature vector,
  encrypted with the health data key and bound to the owner. Owner-only by row-level security.
- Deleted at once when the person withdraws this consent, withdraws the health consent, deletes
  their health data (the vector holds condition flags), deletes the scan, or deletes the account.
- Included in the person's data export. Covered by key rotation (`npm run data:rekey`).
- One impression in ten shows its first three options in a random order *within each tier*
  (checked products never mix with unchecked ones), to measure position bias.
- Impressions are recorded for stored scans only, not for the public product page.

## Export for training

```sh
DATABASE_URL=<db> npm run rec:export -w @nutrilens/web -- --judgments
DATABASE_URL=<db> HEALTH_DATA_KEY=<key> npm run rec:export -w @nutrilens/web -- --events
```

Writes JSON Lines to `services/recommender/data/exports/<date>/` (ignored by git).

- Judgments: one line per graded pair with today's features. Nothing personal.
- Events: user and scan ids replaced by ids made up for that export, times cut to the day,
  and every impression dropped whose combination of conditions fewer than five people share.
  **Still personal data.** Keep it on the training machine and delete it when the model is
  trained: a person who withdraws is removed from the database at once and must not live on in
  an old export.

## On one development machine

`npm run rec:dev -- --app` ([scripts/dev/rec-up.mjs](../scripts/dev/rec-up.mjs); on Windows,
double-click `1-start-everything.cmd`) runs the whole stack in one window, the app included,
without Docker. Without `--app` it runs everything but the app: a real Postgres 17 from the `embedded-postgres` package (data in
`apps/web/.data/rec-dev`), the migrations, a copy of the catalogue from the embedded dev database,
passwords for the two recommender roles, the baseline substitutes model when none is live, the
nightly job, and the service on `127.0.0.1:8100`. It writes a marked block to
`apps/web/.env.local` (`DATABASE_URL`, `RECOMMENDER=ml`, the service address and secret, and a
**provisional** `RECOMMENDER_MIN_SIMILARITY` of 0.8) and then stays in the foreground: Ctrl+C stops
Postgres and the service.

- With `--app`, this window runs the app itself: a NutriLens app already on port 3000 is stopped
  and started again here (the first catalogue copy needs the embedded database to itself, and the
  app has to pick up the new settings). An earlier start window that is still open is closed.
- Accounts, profiles and history are **not** copied (as with `catalogue:copy`). Sign up again, then
  `npm run rec:dev -- admin <email>` (`2-make-admin.cmd`). With one account, the email can be left out.
- A Postgres or service left up by an earlier run (a window closed without Ctrl+C) is used as it is.
- The database is created as UTF-8. One an earlier version of this script made on Windows stores text as
  WIN1252, which cannot hold every product name (the catalogue copy stopped at the first one). It is made
  again when it holds no accounts and no products; otherwise the script stops and says what to do.
- `npm run rec:dev -- off` removes the block: the app is back on the embedded database and the
  rule sort, with its old accounts. The Postgres data is kept.
- `npm run rec:dev -- --setup-only` sets up, checks and stops.
- `npm run rec:dev -- import-popular` (`3-import-popular-products.cmd`) asks Foodinfo for the well-known Nigerian
  products listed in `data/popular-nigeria-foodinfo.txt`, most wanted first, and stops when the month's lookups are
  used up. What the embedded database had already spent this month is counted first (one API key, one
  allowance). It then runs the nightly job and writes `apps/web/.data/rec-dev/catalogue-live.json`.
- `npm run rec:dev -- foodinfo-page 2 Nigeria` (`4-add-foodinfo-page.cmd`) adds one page (100 products) of
  Foodinfo's own list for one request and no lookups, keeping only products Foodinfo says were made in Nigeria
  (`all` instead of a country adds every product). The app's own daily sync adds every product on a page unless
  `FOODINFO_MADE_IN=Nigeria` is set in `apps/web/.env.local`.
- `npm run rec:dev -- train-ranker` (`5-train-ranker.cmd`) exports the judgments, trains a ranker and promotes it
  only when it meets the release rule. Restart the start window afterwards so the service loads a promoted model.
- `npm run rec:dev -- audit` (`6-audit-recommender.cmd`) runs the recommendation audit against the running service
  (step 3 of "Turning it on"). It must end with `Problems: 0`.
- The public product page (`/p/<id>`) always uses the rule sort; the learned order applies to
  signed-in results. `rec.served.ml` counts them.
- The Foodinfo request budget and sync cursor are counted per database, so they start from zero
  in the new one.

Development only: the passwords and the secret it makes up live in
`apps/web/.data/rec-dev/secrets.json`.

## Turning it on

1. Migrate (`npm run db:migrate`), deploy the service with `RECOMMENDER_SECRET` and the read-only
   connection string, run the nightly job once, restart the service.
2. Collect judgments; train and promote a ranker (service README). `promote` refuses a model
   whose test result doesn't beat the rule sort.
3. Run the audit against the service. It must print `Problems: 0`:
   ```sh
   DATABASE_URL=<db> RECOMMENDER_URL=<url> RECOMMENDER_SECRET=<secret> \
     npm run catalogue:recommendation-audit -w @nutrilens/web -- --ranker ml
   ```
   Every option must be one the rules engine made eligible, and an option from another category
   must be a neighbour above the floor. A service failure fails the audit.
4. Update the DPIA, file the model card, and record the **Learned ordering** sign-off on
   `/admin/launch`. Its evidence must name the live model version; a newly promoted model needs
   a new sign-off.
5. Set `RECOMMENDER=ab`. Watch `/admin/launch`: `rec.served.ml` against `rec.fallback.timeout`,
   `.invalid` and `.error`. These count result computations, not page views (results are cached
   for five minutes).
6. `RECOMMENDER=ml` when the comparison holds up.

## Turning it off

Set `RECOMMENDER=rules` (or unset it) and redeploy. Nothing else is needed: the mode is part of
the result cache key, no table has to be emptied, and stored results stay as they were shown.

## What is not done yet

See the list in the service README. In short: the encoder has not been trained (the catalogue
has far fewer than 500 Foodinfo products, so only the baseline substitutes model applies), no
ranker exists until there are judgments, and the Docker image has not been built. The two database
roles, the nightly job, the service and `tests/test_db_integration.py` were checked against a real
Postgres 17 on Linux on 2026-12-05, and `1-start-everything.cmd` ran through to "Ready" on Windows the
same day.
