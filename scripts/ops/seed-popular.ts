/**
 * Adds the Open Food Facts snapshots (popular products and Nigeria) to a catalogue (unverified, attributed;
 * see apps/web/src/server/popular-seed.ts). Safe to run again: existing barcodes are skipped.
 *
 *   DATABASE_URL=<db> npm run catalogue:seed-popular -w @nutrilens/web
 *
 * Dev databases (PGlite) get these automatically on first start.
 */
import { connect } from "@nutrilens/db";
import { NIGERIA_SNAPSHOT, POPULAR_SNAPSHOT, seedPopularProducts, snapshotEntries } from "../../apps/web/src/server/popular-seed";

async function main(): Promise<number> {
  const url = process.env.DATABASE_URL;
  const dataDir = process.env.DATABASE_DIR;
  if (!url && !dataDir) {
    console.error("Set DATABASE_URL (or DATABASE_DIR for a PGlite copy).");
    return 2;
  }
  const h = await connect({ url, dataDir });
  try {
    const added = await seedPopularProducts(h.db);
    const total = snapshotEntries().length;
    console.log(
      `Added ${added} of ${total} products (popular ${POPULAR_SNAPSHOT.fetchedAt}, Nigeria ${NIGERIA_SNAPSHOT.fetchedAt}).${added < total ? ` ${total - added} were already in the catalogue.` : ""}`,
    );
    return 0;
  } finally {
    await h.close();
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(2);
  },
);
