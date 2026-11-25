/**
 * Reads the ingredient lists NutriLens can't read itself (another language, or garbled text)
 * for every live product, and stores each result as a machine reading (label_readings).
 *
 *   DATABASE_URL=<db> npm run catalogue:read-labels -w @nutrilens/web                      # list only: what would be read
 *   DATABASE_URL=<db> LABEL_READER=anthropic npm run catalogue:read-labels -w @nutrilens/web -- --run [--limit 20]
 *   DATABASE_DIR="$PWD/apps/web/.data/dev" …                                               # PGlite; stop `npm run dev` first
 *
 * Listing costs nothing and calls no one. --run sends each label's text and product name (never
 * personal data) to the provider and is billed per label; credentials come from the environment
 * (ANTHROPIC_API_KEY, or an `ant auth login` profile). It is safe to stop and run again: text
 * that already has a reading is skipped.
 *
 * A machine reading is a suggestion: results use it to find allergens, but the product stays
 * "not fully checked" until staff confirm the reading on the product's admin page.
 */
import { connect, eq, inArray, schema } from "@nutrilens/db";
import { labelReaderProvider, labelTextHash, needsReading, readLabelText } from "../../apps/web/src/server/label-reader";

async function main(): Promise<number> {
  const url = process.env.DATABASE_URL;
  const dataDir = process.env.DATABASE_DIR;
  if (!url && !dataDir) {
    console.error("Set DATABASE_URL (or DATABASE_DIR for a PGlite copy).");
    return 2;
  }
  const run = process.argv.includes("--run");
  const limitArg = process.argv.indexOf("--limit");
  const limit = limitArg > 0 ? Math.max(1, Number(process.argv[limitArg + 1]) || 0) : Infinity;
  const provider = labelReaderProvider();
  if (run && provider === "none") {
    console.error("Set LABEL_READER=anthropic to read labels (see README → Environment variables).");
    return 2;
  }

  const h = await connect({ url, dataDir });
  try {
    const rows = await h.db
      .select({ id: schema.products.id, name: schema.productVersions.name, ingredientsText: schema.productVersions.ingredientsText, mayContain: schema.productVersions.mayContain })
      .from(schema.products)
      .innerJoin(schema.productVersions, eq(schema.productVersions.id, schema.products.currentVersionId))
      .where(inArray(schema.products.status, ["verified", "unverified"]));
    const have = new Set((await h.db.select({ h: schema.labelReadings.textHash }).from(schema.labelReadings)).map((r) => r.h));

    // One entry per distinct text: the same label on two products is read once.
    const todo = new Map<string, (typeof rows)[number]>();
    let unreadable = 0;
    for (const r of rows) {
      if (!needsReading(r.ingredientsText)) continue;
      unreadable++;
      const hash = labelTextHash(r.ingredientsText, r.mayContain);
      if (!have.has(hash) && !todo.has(hash)) todo.set(hash, r);
    }
    const chars = [...todo.values()].reduce((t, r) => t + r.ingredientsText.length + r.mayContain.length, 0);
    console.log(`${rows.length} live products: ${rows.filter((r) => !r.ingredientsText.trim()).length} with no ingredient list, ${unreadable} with a list NutriLens can't read.`);
    console.log(`${todo.size} distinct label texts have no reading yet (${chars} characters of label text).`);
    if (!run) {
      for (const r of todo.values()) console.log(`  ${r.id}  ${r.name.slice(0, 40).padEnd(40)}  ${r.ingredientsText.replace(/\s+/g, " ").slice(0, 70)}`);
      console.log("\nNothing was sent anywhere. Add --run (with LABEL_READER=anthropic) to read them.");
      return 0;
    }

    let stored = 0;
    let failed = 0;
    for (const [hash, r] of [...todo].slice(0, limit)) {
      try {
        const reading = await readLabelText({ name: r.name, ingredientsText: r.ingredientsText, mayContain: r.mayContain }, provider);
        if (!reading) {
          failed++;
          console.log(`  ${r.id}: no usable reading`);
          continue;
        }
        await h.db
          .insert(schema.labelReadings)
          .values({
            textHash: hash,
            language: reading.language,
            isIngredientList: reading.isIngredientList,
            ingredientsEn: reading.ingredientsEn,
            mayContainEn: reading.mayContainEn,
            confidence: reading.confidence,
            notes: reading.notes,
            model: reading.model,
            status: "machine",
          })
          .onConflictDoNothing();
        stored++;
        console.log(`  ${r.id}: ${reading.language}, ${reading.isIngredientList ? "ingredient list" : "not an ingredient list"}, confidence ${reading.confidence.toFixed(2)}`);
      } catch (e) {
        failed++;
        console.log(`  ${r.id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    console.log(`\nStored ${stored} machine readings; ${failed} not read. Staff confirm each one on the product's admin page.`);
    return failed && !stored ? 1 : 0;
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
