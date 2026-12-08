# Go live: Vercel + Supabase

The app on Vercel, the database and photo bucket on Supabase. Once this is done the daily jobs
(Foodinfo sync, clean-up, audit export) run every day without anyone's computer being on.

Do the steps in order. Nothing here deletes anything; the local development database stays as it is.

## What runs where

| Piece | Where | Notes |
| --- | --- | --- |
| Web app and API | Vercel project, root directory `apps/web` | `apps/web/vercel.json` sets the build and the daily schedule |
| Database | Supabase Postgres | The app connects through Supabase's pooler |
| Photos and audit exports | Supabase Storage, one **private** bucket | Reached over its S3-compatible endpoint |
| Background jobs | `GET /api/cron/jobs`, called daily by Vercel Cron | Queued work (label reading, re-checks) also runs right after the request that queued it |

## 1. Supabase

1. Create a project. Choose the region closest to your users, and note it: the Vercel functions should run in the nearest Vercel region.
2. **Connect** (top bar) gives the connection strings. You need two, both through the pooler (the "direct" one is IPv6-only, which Vercel can't reach):
   - **Transaction pooler** (port `6543`): this is `DATABASE_URL`.
   - **Session pooler** (port `5432`): this is `DIRECT_DATABASE_URL`, used for migrations and the copy script.
3. **Project Settings › Database › SSL configuration**: download the certificate. Its text is `DATABASE_SSL_CA`. Do not add `sslmode=…` to the connection strings: a value there replaces the certificate check.
4. **Storage**: create a bucket, e.g. `nutrilens`, **not public**.
5. **Storage › S3 connection** (under Storage settings): turn it on, note the endpoint and region, and create an access key. These become `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`. `S3_UPLOAD_ORIGIN` is the endpoint's origin only: `https://<host>` with no path.

The app does not use Supabase's own API, Auth or client keys. Leave the "Data API" off (Project Settings › Data API) so the tables aren't reachable through it at all.

## 2. Create the tables and copy the catalogue

From this repository, on your computer. Keep the two connection strings out of files that are committed.

```sh
# Tables, roles and row-level security
DATABASE_URL="<session pooler URL>" DATABASE_SSL_CA="$(cat prod-ca-2021.crt)" npm run db:migrate

# Stop `npm run dev` first (the local database allows one process at a time), then look before you copy:
SOURCE_DATABASE_DIR=.data/dev TARGET_DATABASE_URL="<session pooler URL>" DATABASE_SSL_CA="$(cat prod-ca-2021.crt)" \
  npm run catalogue:copy -w @nutrilens/web
# ...and copy:
SOURCE_DATABASE_DIR=.data/dev TARGET_DATABASE_URL="<session pooler URL>" DATABASE_SSL_CA="$(cat prod-ca-2021.crt)" \
  npm run catalogue:copy -w @nutrilens/web -- --apply
```

On Windows, run these in Git Bash (the `NAME=value command` form doesn't work in PowerShell or cmd).

If your development data is in the local Postgres that `1-start-everything.cmd` starts (there is a
`DATABASE_URL` in `apps/web/.env.local`), that is the source instead of the `.data/dev` folder.
Leave it running and replace `SOURCE_DATABASE_DIR=.data/dev` with:

```sh
SOURCE_DATABASE_URL="<the DATABASE_URL line from apps/web/.env.local>"
```

`DATABASE_SSL_CA` is applied to the hosted database only, never to one on this machine.

The copy takes products with all their versions, categories, rules versions, the removed and
restored lists, label readings and avoid-word meanings. It leaves out accounts, history, health
profiles, submissions, photos and demo products: production starts with no users. It writes
everything in one transaction and can be run again safely (`--merge` once the target has products).

## 3. Vercel

1. Import the Git repository as a new project. **Root Directory: `apps/web`**. Leave "Include files outside the root directory" on (the app uses `packages/*`). Node.js 22.
2. **Settings › Functions › Region**: the one nearest the Supabase region.
3. **Settings › Environment Variables**, for **Production**:

| Name | Value |
| --- | --- |
| `DATABASE_URL` | Supabase transaction pooler URL (port 6543) |
| `DIRECT_DATABASE_URL` | Supabase session pooler URL (port 5432) |
| `DATABASE_SSL_CA` | The certificate text from step 1.3 |
| `SESSION_SECRET` | New: `openssl rand -base64 48` |
| `HEALTH_DATA_KEY` | New: `openssl rand -base64 32`. **Keep a copy somewhere safe and separate from the database**: without it stored health data can't be read. |
| `APP_URL` | The public address, e.g. `https://nutrilens.ng` (no trailing slash). Until a domain is attached, the project's `https://<name>.vercel.app` address. |
| `CRON_SECRET` | New: `openssl rand -hex 32`. Vercel sends it with the scheduled call. |
| `STORAGE_DRIVER` | `s3` |
| `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_UPLOAD_ORIGIN` | From step 1.5 |
| `FOODINFO_API_KEY`, `FOODINFO_ENCRYPTION_KEY`, `FOODINFO_LICENSED` | As in your local `.env.local`, if Foodinfo is in use |
| `REQUIRE_SECOND_REVIEW` | `0` while there is one reviewer (as locally) |
| `RESEND_API_KEY`, `EMAIL_FROM` | From step 3a. Turns on confirm-by-email sign-up and password-reset emails |

   Use new secrets for production; do not reuse the development `SESSION_SECRET` or `HEALTH_DATA_KEY`. The full list of optional settings is in the README.

   Preview deployments get no database: either leave these variables off Preview (previews then fail to start, which is safe), or point Preview at a second, throwaway Supabase project. Never give Preview the production `DATABASE_URL`.

   **3a. Email (Resend).** Sign-up confirms the email address once Resend is set up:

   1. Create an account at resend.com. **Domains › Add domain**: add a domain you own (a subdomain such as `mail.nutrilens.ng` is fine) and create the DNS records it lists at your domain registrar. Wait for "Verified". Without a verified domain Resend only delivers to your own address, so nobody else could sign up.
   2. **API Keys › Create API key**, permission "Sending access". This is `RESEND_API_KEY`.
   3. `EMAIL_FROM` is the sender on that domain, e.g. `NutriLens <no-reply@mail.nutrilens.ng>`.

   Leave both off and sign-up stays direct (email + password, no confirmation). Optional but recommended with email on: a free Cloudflare Turnstile widget for the site's hostname, as `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` (set both, then redeploy).

4. Deploy. A production build first runs any new migrations (over `DIRECT_DATABASE_URL`), then builds. Set `MIGRATE_ON_BUILD=0` if you'd rather run `npm run db:migrate` by hand.

## 4. First admin

Sign up on the live site with your own email, then from your computer:

```sh
DATABASE_URL="<session pooler URL>" DATABASE_SSL_CA="$(cat prod-ca-2021.crt)" npm run db:set-role -- you@example.com admin
```

Sign out and in again, and set up two-step sign-in when asked ([admin-access.md](admin-access.md)).

## 5. Check it

- `https://<site>/browse` lists the catalogue; a product page opens.
- Sign up, set needs, scan or search a product: the result shows. With Resend set up, sign-up shows "Check your email" and the link in the email opens the choose-a-password page; Resend › Emails shows the message as delivered.
- Background jobs, by hand (expect `{"ok":true,"ran":<number>}`; without the header, 401):

  ```sh
  curl -H "Authorization: Bearer <CRON_SECRET>" https://<site>/api/cron/jobs
  ```

- Vercel › project › **Cron Jobs** lists `/api/cron/jobs`, daily at 00:10 UTC. The next morning its log should show a 200.
- Photo upload: on `/submit`, add a photo with the browser's network tab open. The `PUT` must go to `S3_UPLOAD_ORIGIN` and return 200. If the browser reports a CORS error, see [photo-uploads.md](photo-uploads.md).

## Limits to know about

- **Schedule.** Vercel's Hobby plan runs a cron once a day, at some point within the hour given. That suits the daily jobs. Work queued by a request runs right after that request; if such a run is cut short, the job waits for the next request that queues work or for the daily run. On Pro, change the schedule in `apps/web/vercel.json` to `*/10 * * * *` to sweep every ten minutes.
- **Abandoned uploads.** Supabase Storage has no lifecycle rules, so photos uploaded but never attached to a submission stay in `quarantine/` (nothing there is ever served). Empty that folder from the Supabase dashboard now and then.
- **Supabase free plan** pauses a project after a week with no activity and keeps no point-in-time backups. The daily job run queries the database, which should keep it awake; check the project is still active after the first week. For backups see [scripts/ops/README.md](../../scripts/ops/README.md); `backup.sh` works with the session pooler URL.
- **Connections.** Each Vercel function instance opens at most 3 connections (`DATABASE_POOL_MAX`); the Supabase pooler shares them. Row-level security settings are set per transaction, which is what the transaction pooler needs.

## Rolling back

Vercel › Deployments › an earlier deployment › **Promote to Production** puts the previous code back at once. Migrations only add things and are not undone by a rollback; earlier code runs against the newer tables.
