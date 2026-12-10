# Operations scripts

Recommender scripts (`export-training.ts`, `recommendation-audit.ts --ranker ml`) are described
in [docs/recommender.md](../../docs/recommender.md). A training export of events is personal
data: it is written under `services/recommender/data/` (ignored by git) and must be deleted
when the model is trained.

`why-no-options.ts` answers "why does this product get no better option?" for one set of health
needs: what the result page would offer, and the stage that removed every other product in the
category. Read-only: `DATABASE_URL=<db> npm run catalogue:why-no-options -w @nutrilens/web -- indomie milo`.

# Backups and restore

Drill and sign-off: [docs/runbooks/restore-drill.md](../../docs/runbooks/restore-drill.md).

## What must be backed up

| What | Where | How |
| --- | --- | --- |
| Postgres (all tables) | Managed Postgres (Neon or Supabase) | Provider point-in-time recovery, **plus** a nightly `pg_dump` kept off-provider |
| Uploaded photos | Object storage (`storage()` in the app) | Bucket versioning with 30-day retention of old versions (the app deletes photos of rejected or withdrawn submissions after 30 days) |
| Audit exports | Object storage, `audit/*.csv` | Same bucket; written daily by the `daily.audit_export` job |
| `HEALTH_DATA_KEY`, `SESSION_SECRET` | Secret manager | Stored separately from the database backups. **A database backup without the key cannot be decrypted; a key stored next to the backup protects nothing.** |

Retention: 30 days for every backup (privacy policy, plan loophole P4).

## Provider point-in-time recovery

- **Neon:** history retention of at least 7 days (paid plan); restore by creating a branch at a
  timestamp. The branch URL is the scratch database for the drill.
- **Supabase:** enable PITR add-on; restore into a new project, never in place.

## Nightly logical backup

```sh
# Encrypted, compressed custom-format dump. Run from a scheduled job with a read-only role.
scripts/ops/backup.sh "$BACKUP_DATABASE_URL" /secure/backups
```

`backup.sh` writes `nutrilens-<UTC timestamp>.dump` (pg_dump custom format) and a `.sha256`
checksum next to it. Encrypt or upload it with your storage tool (for example
`age -r <recipient>` or a bucket with server-side encryption) and delete local copies.
Personal tables already hold encrypted health data, but the dump also contains emails, phone
numbers and audit entries, so treat it as personal data.

## Restore into a scratch database

```sh
scripts/ops/restore-scratch.sh /secure/backups/nutrilens-20261117T020000Z.dump "$SCRATCH_URL"
```

The script refuses to run if the target URL looks like production (`PRODUCTION_DATABASE_HOST`
appears in it) and restores with `--no-owner --no-privileges`. Then run the verifier as the
runbook describes.

## Requirements

`pg_dump` / `pg_restore` at the same or a newer major version than the server, `sha256sum`, bash.
