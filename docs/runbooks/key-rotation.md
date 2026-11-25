# Runbook: rotating HEALTH_DATA_KEY and SESSION_SECRET

**Status:** `SESSION_SECRET` can be rotated today (with sign-out of everyone). `HEALTH_DATA_KEY`
rotation is built (2026-11-17, finding F-04): keyring, key ids, `npm run data:rekey` and
`restore:verify --require-key`. It still needs one rehearsal on staging before it is used for real.

Rotate when: a key may have been exposed (leaked log, departed engineer with access, compromised
CI), and otherwise once a year.

## 1. SESSION_SECRET

**What it protects.** It signs the session cookie, which carries a session id
([session-token.ts](../../apps/web/src/server/session-token.ts)). Sessions are rows in the
database, so the secret only proves the cookie wasn't forged.

**Rotate now (no code needed):**
1. Generate a new value: `openssl rand -base64 48` (at least 32 characters).
2. Put it in the secret manager and redeploy.
3. Every existing cookie fails verification, so everyone is signed out and signs in again.
   Saved offline results are deleted on their next page load (decision 0003).
4. If the old secret was exposed, also revoke all session rows:
   `UPDATE sessions SET revoked_at = now() WHERE revoked_at IS NULL;`
5. Audit note: record the rotation in the ops log (who, when, why).

**Code for rotation without signing everyone out (small, optional):** accept
`SESSION_SECRET_PREVIOUS` in `config.ts`; `verifySession` tries the current secret, then the
previous one; `signSession` always uses the current one. Remove the previous value after the
longest session lifetime has passed.

## 2. HEALTH_DATA_KEY

**What it protects.** AES-256-GCM field encryption ([crypto.ts](../../apps/web/src/server/crypto.ts)),
ciphertext format `v1:<iv>:<tag>:<ciphertext>`, with the owner bound in as associated data:

| Column | Associated data |
| --- | --- |
| `health_profiles` data | `health:<user id>` |
| `scans` snapshot | `scanAad(user id)` in snapshots.ts |
| `users.mfa_secret_enc` | `mfa:<user id>` |

**Never just change `HEALTH_DATA_KEY`:** every existing value would become undecryptable. Add the
new key in front of it in `HEALTH_DATA_KEYS` instead (procedure below).

**What was built** (the original design, kept for reference; item 3 is a resumable CLI,
`scripts/ops/rekey.ts`, rather than a queued job, because health profiles are owner-only and
are walked one user at a time):
1. **Key ids in the ciphertext.** Write `v2:<key id>:<iv>:<tag>:<ct>`. Keep reading `v1` as
   key id `k1`. `decrypt` picks the key by id.
2. **Keyring config.** `HEALTH_DATA_KEYS="k2:<base64>,k1:<base64>"` with the first entry used for
   new writes; `HEALTH_DATA_KEY` stays accepted as `k1` for compatibility. Start-up refuses a
   keyring whose current key is missing or not 32 bytes.
3. **Re-encryption job.** A `jobs` task that walks each table in batches (by primary key), and in
   one transaction per batch decrypts with the old key id and writes with the current one. It
   runs in system mode (row-level security), logs only counts, and is resumable.
4. **Verifier.** Extend `scripts/ops/verify-restore.ts` with `--require-key k2` to report how
   many values still use an older key.
5. **Tests.** Round-trip v1 → v2; mixed keyring; wrong AAD still fails; the job is idempotent.

**Procedure once built:**
1. Generate: `openssl rand -base64 32`.
2. Deploy with `HEALTH_DATA_KEYS="k2:<new>,k1:<old>"`. New writes use k2.
3. `npm run data:rekey -w @nutrilens/web -- --dry-run` (counts per key id), then without
   `--dry-run`. If it stops, run it again (or pass `--after <last position>`). It exits 1 if any
   value could not be decrypted. Then `npm run restore:verify -w @nutrilens/web -- --require-key k2`.
4. Take a backup and run the restore drill **with the new keyring**.
5. Remove k1 from the keyring and redeploy. Destroy k1 only after the backup retention period
   (30 days) has passed, because older backups still need it.

**If the key is exposed** before this exists: health data is still protected by database access
controls and row-level security, but treat it as a possible breach and follow the breach steps in
[docs/compliance/ndpc-checklist.md](../compliance/ndpc-checklist.md). Prioritise building the
code above.
