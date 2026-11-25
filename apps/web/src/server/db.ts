import "server-only";
import { connect, migrate, type Db, type DbHandle } from "@nutrilens/db";
import { assertProductionReady, config } from "./config";

/**
 * One database handle per server process.
 * - Production: Postgres (DATABASE_URL). Migrations run explicitly: `npm run db:migrate`.
 * - Dev / e2e: embedded PGlite in DATABASE_DIR, migrated automatically on first use.
 */

const g = globalThis as unknown as { __nlDb?: Promise<DbHandle> };

async function open(): Promise<DbHandle> {
  assertProductionReady();
  const h = await connect({ url: config.databaseUrl, dataDir: config.databaseDir });
  if (h.kind === "pglite") {
    await migrate(h.db);
    // Demo catalogue for tests and e2e only (fix plan P0-06: a dev server shouldn't offer them).
    if (config.showDemo) await (await import("./catalogue")).seedDemoCatalogue(h.db);
    // Real products (Open Food Facts snapshots, unverified). Production: npm run catalogue:seed-popular or /admin/off.
    // e2e gets only the 32 curated ones: its tests expect a small, predictable catalogue.
    if (config.seedDemo) {
      const seed = await import("./popular-seed");
      await seed.seedPopularProducts(h.db, config.e2e ? [seed.POPULAR_SNAPSHOT] : seed.SNAPSHOTS);
      // Countries of sale, marks and NAFDAC numbers for products seeded before migration 0013.
      await seed.backfillSnapshotFacts(h.db, config.e2e ? [seed.POPULAR_SNAPSHOT] : seed.SNAPSHOTS);
      // Alcohol %, caffeine, iron and the rest of the label, for products imported before it was stored.
      await seed.backfillSnapshotExtras(h.db, config.e2e ? [seed.POPULAR_SNAPSHOT] : seed.SNAPSHOTS);
      // Duplicate guest views from before the merge was idempotent (P4-02 leftover).
      await (await import("./history-cleanup")).dedupeGuestHistory(h.db, true);
    }
  }
  return h;
}

export async function getDb(): Promise<Db> {
  g.__nlDb ??= open().catch((e) => {
    g.__nlDb = undefined;
    throw e;
  });
  return (await g.__nlDb).db;
}
