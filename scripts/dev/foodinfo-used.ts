/**
 * Prints what a database has counted against this month's Foodinfo allowance, as one line of JSON:
 * {"lookups":57,"requests":81}. Read-only.
 *
 * For scripts/dev/rec-up.mjs: the allowance belongs to the API key, not to a database, so when
 * development moves from the embedded database to Postgres the month's numbers go with it.
 *
 *   DATABASE_DIR=apps/web/.data/dev npx tsx scripts/dev/foodinfo-used.ts     (stop anything using that folder first)
 */
import { connect, sql } from "@nutrilens/db";

async function main(): Promise<number> {
  const url = process.env.DATABASE_URL || undefined;
  const dataDir = process.env.DATABASE_DIR || undefined;
  if (!url && !dataDir) {
    console.error("Set DATABASE_DIR (a PGlite folder) or DATABASE_URL.");
    return 2;
  }
  const h = await connect({ url, dataDir });
  try {
    const now = new Date();
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
    const r = await h.db.execute(sql`SELECT key, count FROM rate_limits WHERE key IN ('foodinfo:lookups', 'foodinfo:requests') AND window_start = ${month}::timestamptz`);
    const rows = (r as unknown as { rows: { key: string; count: number }[] }).rows;
    const used = (kind: string) => Number(rows.find((x) => x.key === `foodinfo:${kind}`)?.count ?? 0);
    console.log(JSON.stringify({ lookups: used("lookups"), requests: used("requests") }));
    return 0;
  } finally {
    await h.close();
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
