/**
 * Live check of 2026-12-10: "Checked against pack" was on records imported from Open Food Facts
 * (Coca-Cola 5449000664686, Indomie Cup 0089686122015, Milo, Nutzy Honey Peanut Spread, Aquarina)
 * whose pages still said "Unit assumed", and the mark alone removed "may not be the Nigerian
 * recipe". The app now refuses such a mark (packCheckProblems in
 * apps/web/src/server/catalogue-admin.ts). This script finds the records marked before that and
 * sets them back to unverified. The same two rules:
 *
 * - a drink whose label is per 100 g (the unit was never confirmed from the pack);
 * - a record from Open Food Facts with no Nigerian barcode (615…), no NAFDAC number and no
 *   reviewer's "sold in Nigeria" confirmation.
 *
 * Versions are immutable and stay as they are; only products.status changes, with one audit_log
 * row. A record that really was checked against a pack can be marked again from Admin → Verify
 * once its unit or its proof of origin is filled in.
 *
 *   DATABASE_URL=<db> npx tsx scripts/ops/reset-unproven-verified.ts            (dry run: lists them, with who marked each)
 *   DATABASE_URL=<db> npx tsx scripts/ops/reset-unproven-verified.ts --apply
 *   DATABASE_DIR=apps/web/.data/dev npx tsx scripts/ops/reset-unproven-verified.ts
 *
 * Back up first. With DATABASE_DIR, stop the dev server: PGlite allows one process at a time.
 */
import { connect, sql } from "@nutrilens/db";

interface Row {
  id: string;
  barcode: string | null;
  source: string;
  name: string;
  unit_assumed: boolean;
  no_origin_proof: boolean;
  self_approved: boolean | null;
  review_note: string | null;
  reviewed_at: string | Date | null;
  author: string | null;
  approver: string | null;
}

const rowsOf = <T>(r: unknown): T[] => (Array.isArray(r) ? (r as T[]) : ((r as { rows?: T[] }).rows ?? []));

/** A NAFDAC number as isNafdacNumber() reads it (packages/rules/src/quality.ts): two characters, a dash, digits. */
const HAS_NAFDAC = `coalesce(p.nafdac, '') ~* '^[A-Z0-9]{2}\\s?-\\s?[0-9]{3,6}[A-Z]?$'`;
const NIGERIAN_BARCODE = `(p.barcode LIKE '615%' AND length(p.barcode) = 13)`;
const UNIT_ASSUMED = `(v.kind = 'drink' AND v.label_basis = '100g')`;
const NO_ORIGIN_PROOF = `(p.source = 'off' AND NOT ${NIGERIAN_BARCODE} AND NOT ${HAS_NAFDAC} AND NOT p.origin_confirmed)`;

async function main(): Promise<number> {
  const url = process.env.DATABASE_URL;
  const dataDir = process.env.DATABASE_DIR;
  if (!url && !dataDir) {
    console.error("Set DATABASE_URL (or DATABASE_DIR for a PGlite database).");
    return 2;
  }
  const apply = process.argv.includes("--apply");
  const h = await connect({ url, dataDir });
  try {
    const found = rowsOf<Row>(
      await h.db.execute(
        sql.raw(`
SELECT p.id, p.barcode, p.source, v.name,
       ${UNIT_ASSUMED} AS unit_assumed, ${NO_ORIGIN_PROOF} AS no_origin_proof,
       v.self_approved, v.review_note, v.reviewed_at,
       v.created_by::text AS author, v.approved_by::text AS approver
  FROM products p
  JOIN product_versions v ON v.id = p.current_version_id
 WHERE p.status = 'verified' AND p.merged_into_id IS NULL AND NOT p.is_demo
   AND (${UNIT_ASSUMED} OR ${NO_ORIGIN_PROOF})
 ORDER BY v.reviewed_at NULLS LAST, p.id`),
      ),
    );
    console.log(`Marked "Checked against pack" without a confirmed unit or proof of the Nigerian product: ${found.length}`);
    for (const r of found) {
      const why = [r.unit_assumed ? "unit assumed" : "", r.no_origin_proof ? "no proof of origin" : ""].filter(Boolean).join(", ");
      const when = r.reviewed_at ? new Date(r.reviewed_at).toISOString().slice(0, 16).replace("T", " ") : "no review date";
      console.log(`- ${r.id} | ${r.barcode ?? "no barcode"} | ${r.name.slice(0, 50)} | ${why}`);
      console.log(`    ${r.self_approved ? "self-approved" : "second reviewer"} · author ${r.author ?? "script or import"} · approved by ${r.approver ?? "nobody"} · ${when}`);
      if (r.review_note) console.log(`    note: ${r.review_note.slice(0, 160)}`);
    }
    if (!found.length) return 0;
    if (!apply) {
      console.log("\nDry run. Run again with --apply to set these back to unverified.");
      return 0;
    }
    const ids = found.map((r) => r.id);
    await h.db.transaction(async (tx) => {
      await tx.execute(sql`UPDATE products SET status = 'unverified', updated_at = now() WHERE status = 'verified' AND id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`);
      await tx.execute(
        sql`INSERT INTO audit_log (actor_id, action, target, metadata) VALUES (NULL, 'catalogue.unproven_verified_reset', 'catalogue', ${JSON.stringify({
          count: ids.length,
          ids,
          reason: "Marked as checked against the pack with an assumed unit or no proof of the Nigerian product (live check 2026-12-10)",
        })}::jsonb)`,
      );
    });
    console.log(`\nSet ${ids.length} product${ids.length === 1 ? "" : "s"} back to unverified. Results are worked out again within 5 minutes.`);
    return 0;
  } finally {
    await h.close();
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
