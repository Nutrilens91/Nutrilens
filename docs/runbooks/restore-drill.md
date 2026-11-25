# Runbook: backup restore drill

Feeds the launch gate **"Backup restore drill passed"** (`restore_drill`, must be repeated every
90 days). Backup commands: [scripts/ops/README.md](../../scripts/ops/README.md).
Verifier: [scripts/ops/verify-restore.ts](../../scripts/ops/verify-restore.ts).

**Who:** one engineer runs it, a second person watches and signs the checklist.
**Time:** about 1 hour. **Never** restore over production, and never point the verifier's
`--compare` step at production.

## 1. Before you start

- [ ] A scratch Postgres database exists that nobody else uses (a Neon/Supabase branch, or a
      local `postgres:16` container). Note its URL as `SCRATCH_URL`.
- [ ] You have a **read-only** role on production for the baseline (`SOURCE_URL`).
- [ ] You have the production `HEALTH_DATA_KEY` from the secret store. Do not paste it into chat,
      tickets or shell history (use `read -s HEALTH_DATA_KEY` or the secret manager's CLI).

## 2. Take the baseline

Run against production at (or just after) the backup point:

```sh
DATABASE_URL="$SOURCE_URL" npm run restore:verify -w @nutrilens/web -- --counts-out baseline.json
```

`baseline.json` holds only table names and row counts.

## 3. Restore

Pick the path that matches how backups are taken (see scripts/ops/README.md):

- **Provider point-in-time restore (Neon / Supabase):** create a branch or restore to a new
  project at the backup time. Use its URL as `SCRATCH_URL`.
- **pg_dump file:** `scripts/ops/restore-scratch.sh <dump file> "$SCRATCH_URL"`

Write down when the restore started and finished: that is the measured recovery time.

## 4. Verify

```sh
DATABASE_URL="$SCRATCH_URL" HEALTH_DATA_KEY="$HEALTH_DATA_KEY" \
  npm run restore:verify -w @nutrilens/web -- --compare baseline.json --sample 25
```

It checks every migration is recorded, row counts per table match the baseline, and that a random
sample of health profiles, scan snapshots and MFA secrets still decrypt. It prints counts only,
never decrypted data. Exit code 0 means all checks passed.

Counts may legitimately differ for tables written to between the baseline and the backup point
(`sessions`, `rate_limits`, `jobs`, `audit_log`, `analytics_daily`); explain any difference.

## 5. Smoke test (optional, recommended)

Start the app against the scratch database (`DATABASE_URL="$SCRATCH_URL" npm run start`) on a
machine with no public access, sign in with a staff test account, open a product page and a
history entry.

## 6. Clean up

- [ ] Drop the scratch database / delete the branch.
- [ ] Delete `baseline.json` and any dump files copied locally.
- [ ] Clear the key from the shell (`unset HEALTH_DATA_KEY`).

## 7. Sign-off checklist

| Check | Result |
| --- | --- |
| Backup point used (date/time, UTC) | |
| Restore started / finished; recovery time | |
| Verifier exit code 0 | |
| All migrations present | |
| Row-count differences explained | |
| Health data decrypts (n of n sampled) | |
| Scratch database destroyed | |
| Run by / witnessed by | |

Then record it on `/admin/launch` → **Backup restore drill passed** → sign off, with the
table above as the note. The gate turns "not met" again after 90 days.

## Backup retention (for the privacy policy)

Backups keep deleted accounts for up to the retention period (plan loophole P4). Keep backups
for **30 days**, and say so in the privacy policy. If a restore ever brings back an account that
was deleted after the backup was taken, delete it again using the deletion register (audit
entries `account.deleted`) before the restored database goes live.
