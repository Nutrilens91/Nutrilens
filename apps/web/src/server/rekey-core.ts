/**
 * Re-encryption after a HEALTH_DATA_KEY rotation (finding F-04, docs/runbooks/key-rotation.md).
 * No "server-only" import: used by scripts/ops/rekey.ts and by tests.
 *
 * - Walks users by id in batches; one transaction per user for their health profile and
 *   results, under that user's row-level security (health profiles are owner-only).
 * - Values already on the current key are skipped, so it is idempotent and resumable
 *   (`after` = the last user id printed).
 * - Reports counts only, never a decrypted value, email or phone. The one id it returns is the
 *   resume position (an opaque user id).
 */
import { and, asc, eq, gt, isNotNull, schema, withUser, type Db } from "@nutrilens/db";
import { keyIdOf, reencrypt, type Keyring } from "./crypto";

export interface RekeyCounts {
  users: number;
  /** Values per key id before re-encryption (dry run: all there is). */
  byKey: Record<string, number>;
  rewritten: number;
  /** Couldn't be decrypted with any key in the ring (left as they are). */
  failed: number;
  /** Last user id processed: pass as `after` to resume. */
  last: string | null;
}

export async function rekeyAll(db: Db, ring: Keyring, opts: { dryRun?: boolean; batch?: number; after?: string | null } = {}): Promise<RekeyCounts> {
  const batch = Math.min(Math.max(opts.batch ?? 200, 1), 1000);
  const out: RekeyCounts = { users: 0, byKey: {}, rewritten: 0, failed: 0, last: opts.after ?? null };
  const seen = (enc: string) => {
    const id = keyIdOf(enc) ?? "unknown";
    out.byKey[id] = (out.byKey[id] ?? 0) + 1;
  };
  /** The new value, or null to leave it (already current, dry run, or unreadable). */
  const next = (enc: string, aad: string): string | null => {
    seen(enc);
    try {
      const v = reencrypt(enc, ring, aad);
      if (v === null || opts.dryRun) return null;
      out.rewritten++;
      return v;
    } catch {
      out.failed++;
      return null;
    }
  };

  for (;;) {
    const users = await db
      .select({ id: schema.users.id, mfa: schema.users.mfaSecretEnc })
      .from(schema.users)
      .where(out.last ? gt(schema.users.id, out.last) : undefined)
      .orderBy(asc(schema.users.id))
      .limit(batch);
    if (!users.length) break;
    for (const u of users) {
      await withUser(db, u.id, async (tx) => {
        const profiles = await tx.select({ enc: schema.healthProfiles.dataEnc }).from(schema.healthProfiles);
        for (const p of profiles) {
          const v = next(p.enc, `health:${u.id}`);
          if (v) await tx.update(schema.healthProfiles).set({ dataEnc: v }).where(eq(schema.healthProfiles.userId, u.id));
        }
        const scans = await tx.select({ id: schema.scans.id, enc: schema.scans.resultEnc }).from(schema.scans).where(isNotNull(schema.scans.resultEnc));
        for (const s of scans) {
          const v = next(s.enc!, `scan:${u.id}`);
          if (v) await tx.update(schema.scans).set({ resultEnc: v }).where(eq(schema.scans.id, s.id));
        }
        // Feature snapshots of consented recommendation events (migration 0022).
        const events = await tx.select({ id: schema.recEvents.id, enc: schema.recEvents.featuresEnc }).from(schema.recEvents).where(isNotNull(schema.recEvents.featuresEnc));
        for (const e of events) {
          const v = next(e.enc!, `rec:${u.id}`);
          if (v) await tx.update(schema.recEvents).set({ featuresEnc: v }).where(eq(schema.recEvents.id, e.id));
        }
      });
      // users has no row-level security (and the app role can't write it): plain connection.
      if (u.mfa) {
        const v = next(u.mfa, `mfa:${u.id}`);
        // Only if it wasn't changed meanwhile (e.g. two-step set up again).
        if (v) await db.update(schema.users).set({ mfaSecretEnc: v }).where(and(eq(schema.users.id, u.id), eq(schema.users.mfaSecretEnc, u.mfa)));
      }
      out.users++;
      out.last = u.id;
    }
  }
  return out;
}
