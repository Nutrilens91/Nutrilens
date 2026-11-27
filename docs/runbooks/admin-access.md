# Admin access, publishing and pack checks

For the team and QA. Covers making the first admin, how a one-person team publishes changes,
and where the catalogue work lists are (pending issues after Retest 4, F1 to F6).

## 1. Make an admin (first admin only)

1. Create the account in the app: `/sign-up` (locally, any email works; messages go to `/dev/outbox`).
2. **Stop the dev server.** PGlite, the local database, allows one process at a time. On Windows,
   Ctrl+C can leave a `node.exe` (`next/dist/server/lib/start-server.js`) running: check with
   `netstat -ano | findstr :3000` and end it with `Stop-Process -Id <pid>` or Task Manager.
3. From the repository root:

   ```bash
   npm run db:set-role -- you@example.com admin
   ```

   It prints which database it used: `apps/web/.data/dev` by default (set `DATABASE_DIR` for
   another PGlite folder, or `DATABASE_URL` for Postgres). Roles: `user`, `reviewer`, `admin`.
   The change is written to the audit log.
4. Start the server again (`npm run dev`), sign in, and open `/admin`. Staff pages ask you to set
   up **two-step verification** (an authenticator app) the first time, then for a fresh code
   when the last one is old.

After the first admin, manage roles in the app at **`/admin/users`** (with a reason, audited).

## 2. QA accounts for the end-to-end tests

`NUTRILENS_E2E_ADMIN_EMAIL` (comma-separated emails) makes those accounts admins **when they are
created**, and only in e2e mode (`NUTRILENS_E2E=1` with a loopback `APP_URL`). Playwright sets
both in `apps/web/playwright.config.ts`; the emails are in `apps/web/e2e/constants.ts`
(`E2E_ADMIN_EMAIL` is `admin-e2e@example.com`). `npm run test:e2e` uses them; nothing else needs
setting. A new admin test account goes into that list in `playwright.config.ts`.

For **manual** QA of the admin area (Retest 5), the setting doesn't apply: it is ignored outside
e2e mode. Give the tester's account the admin role with `db:set-role` (section 1), or from
`/admin/users` once one admin exists, and have them set up two-step verification on first visit.

## 3. Publishing with a one-person team

Changes to ingredients, "may contain", category, food/drink, a traffic-light band or the
Verified tick need a second reviewer (the four-eyes rule). With one staff account, switch it
off:

```bash
REQUIRE_SECOND_REVIEW=0   # in apps/web/.env.local, or the server's environment; restart after
```

Then an admin can publish their own change by giving a reason: in the editor ("Publish now
without a second reviewer: why?"), on the product's pending change, on `/admin/pending`, or with
Verify on `/admin/verify`. The reason, the admin and the time go into the audit log
(`catalogue.version_self_approved`), and the version history shows **Self-approved**. The
database refuses a self-approval without the flag and a reason. Reviewers (not admins) can never
approve their own changes. Turn the rule back on (remove the setting) once there is a second
reviewer.

## 4. Pack check in three clicks

1. On a product page (`/p/<id>`) or a scan result, staff see **Edit in admin** and **Mark as
   checked against pack**.
2. **Mark as checked against pack** opens the editor with "checked every field" ticked and the
   label photos open. Compare each field with the pack, correct what differs.
3. With `REQUIRE_SECOND_REVIEW=0`, type the reason and **Save new version**: it is live at once.

## 5. Work lists

| Page | What |
| --- | --- |
| `/admin/verify` | Community and Auto-checked products, most looked-up first, with photos: Verify, Fix, Reject. Tick "No ingredient list only" for the pack-check queue of restored products. |
| `/admin/pending` | Every change waiting for approval, with what it changes, who made it and how long it has waited. |
| `/admin/removed` | Products taken out of the catalogue (the clean-up of 26 November, or Reject). Admins can Restore. |
| `/admin/coverage` | Coverage numbers and data work lists. |

Bulk restore of the 26 November clean-up: `scripts/ops/restore-products.ts` (dev server stopped).
