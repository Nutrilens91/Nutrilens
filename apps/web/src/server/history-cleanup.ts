/**
 * Duplicate guest views from before the guest merge was made idempotent (Retest 1/2, P4-02
 * leftover): guest-merge scans of the same product for the same person within an hour of an
 * earlier one. Scans with logged "Eaten" entries are kept. Idempotent. Also run by hand with
 * scripts/ops/dedupe-guest-history.ts. No "server-only": the script imports it.
 */
import { sql, withSystem, type Db } from "@nutrilens/db";

const DUPLICATES = sql`
  SELECT s.id FROM scans s
  WHERE s.method = 'guest_merge'
    AND EXISTS (
      SELECT 1 FROM scans e
      WHERE e.user_id = s.user_id AND e.product_id = s.product_id AND e.method = 'guest_merge'
        AND (e.created_at < s.created_at OR (e.created_at = s.created_at AND e.id < s.id))
        AND s.created_at - e.created_at < interval '1 hour'
    )
    AND NOT EXISTS (SELECT 1 FROM consumption_logs l WHERE l.scan_id = s.id)`;

/** Returns the duplicate scan ids; removes them when `apply`. */
export async function dedupeGuestHistory(db: Db, apply: boolean): Promise<string[]> {
  const found = await withSystem(db, (tx) => tx.execute(DUPLICATES));
  const ids = (found as unknown as { rows: { id: string }[] }).rows.map((r) => r.id);
  if (apply && ids.length) await withSystem(db, (tx) => tx.execute(sql`DELETE FROM scans WHERE id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`));
  return ids;
}
