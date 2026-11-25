/**
 * One-off clean-up (Retest 1, P4-02 leftover): before the guest merge was made idempotent, each
 * guest view could be added to History twice. This removes the extra copies: guest-merge scans of
 * the same product for the same person within an hour of an earlier one. Scans with logged
 * "Eaten" entries are kept. Only scan rows change; nothing else about anyone is read.
 *
 *   DATABASE_DIR=apps/web/.data/dev npx tsx scripts/ops/dedupe-guest-history.ts          (dry run)
 *   DATABASE_DIR=apps/web/.data/dev npx tsx scripts/ops/dedupe-guest-history.ts --apply
 *   DATABASE_URL=<db> npx tsx scripts/ops/dedupe-guest-history.ts --apply
 *
 * Stop the dev server first when using DATABASE_DIR: PGlite allows one process at a time.
 */
import { connect } from "@nutrilens/db";
import { dedupeGuestHistory } from "../../apps/web/src/server/history-cleanup";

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
    const ids = await dedupeGuestHistory(h.db, apply);
    console.log(apply ? `Removed ${ids.length} duplicate guest views.` : `${ids.length} duplicate guest views found. Run again with --apply to remove them.`);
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
