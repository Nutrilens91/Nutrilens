/**
 * Writes training data for the recommender (docs/recommender.md, services/recommender/README.md).
 * Read-only on the database.
 *
 *   DATABASE_URL=<db> npm run rec:export -w @nutrilens/web -- --judgments
 *   DATABASE_URL=<db> HEALTH_DATA_KEY=<key> npm run rec:export -w @nutrilens/web -- --events
 *   npm run rec:export -w @nutrilens/web -- --feature-names     # rewrites services/recommender/feature-names.json
 *
 * --judgments   staff grades, one line per graded pair, with the features the app computes for
 *               the pair today. Nothing personal.
 * --events      what consenting people were shown and did. PERSONAL DATA even after this script
 *               replaces user and scan ids with ids made up for this export, cuts times to the
 *               day and drops impressions whose combination of health conditions fewer than
 *               --min-people (default 5) people share. Keep the folder on the training machine
 *               only and delete it when the model is trained: a person who withdraws consent is
 *               removed from the database at once, and must not live on in an old export.
 * --out <dir>   default services/recommender/data/exports/<today> (ignored by git).
 *
 * Exit codes: 0 written, 2 the script could not run.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect, schema, withSystem } from "@nutrilens/db";
import { parseKeyring, decrypt } from "../../apps/web/src/server/crypto";
import { recProfile } from "../../apps/web/src/lib/rec-profiles";
import { exportEvents, exportJudgments, MIN_PEOPLE } from "../../apps/web/src/server/rec-export-core";
import { FEATURE_NAMES, type Features } from "../../apps/web/src/server/rec-features";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

/** The repository root, whether the script is run from it or from apps/web. */
function root(): string {
  for (const dir of [process.cwd(), resolve(process.cwd(), "../..")]) if (existsSync(join(dir, "services", "recommender"))) return dir;
  throw new Error("Run this from the repository root or from apps/web.");
}

const jsonl = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");

async function main(): Promise<number> {
  const wantNames = process.argv.includes("--feature-names");
  const wantJudgments = process.argv.includes("--judgments");
  const wantEvents = process.argv.includes("--events");
  if (!wantNames && !wantJudgments && !wantEvents) {
    console.error("Say what to export: --judgments, --events or --feature-names.");
    return 2;
  }
  const base = root();
  if (wantNames) {
    const file = join(base, "services", "recommender", "feature-names.json");
    writeFileSync(file, `${JSON.stringify(FEATURE_NAMES, null, 2)}\n`);
    console.log(`${FEATURE_NAMES.length} feature names written to ${file}`);
    if (!wantJudgments && !wantEvents) return 0;
  }

  const url = process.env.DATABASE_URL;
  const dataDir = process.env.DATABASE_DIR;
  if (!url && !dataDir) {
    console.error("Set DATABASE_URL (or DATABASE_DIR for a PGlite copy).");
    return 2;
  }
  const minPeople = Number(arg("--min-people") ?? MIN_PEOPLE);
  if (!Number.isInteger(minPeople) || minPeople < MIN_PEOPLE) {
    console.error(`--min-people must be a whole number, ${MIN_PEOPLE} or more.`);
    return 2;
  }
  const out = resolve(arg("--out") ?? join(base, "services", "recommender", "data", "exports", new Date().toISOString().slice(0, 10)));
  const h = await connect({ url, dataDir });
  try {
    mkdirSync(out, { recursive: true });
    const manifest: Record<string, unknown> = { exportedAt: new Date().toISOString(), featureNames: FEATURE_NAMES };

    if (wantJudgments) {
      // The app's own result code computes the features, so training sees what serving sends.
      (globalThis as unknown as { __nlDb?: unknown }).__nlDb = Promise.resolve(h);
      const { widePool } = await import("../../apps/web/src/server/results");
      const { getProduct } = await import("../../apps/web/src/server/catalogue");
      const rows = await h.db.select().from(schema.recJudgments);
      const { judgments, stats } = await exportJudgments(rows, async (profileKey, productId, candidateIds) => {
        const found = new Map<string, Features>();
        const profile = recProfile(profileKey);
        const scanned = profile ? await getProduct(productId) : null;
        if (!profile || !scanned || scanned.id !== productId) return found;
        const { gate, featuresOf } = await widePool(scanned, profile.needs);
        for (const e of gate.eligible) if (candidateIds.includes(e.product.id)) found.set(e.product.id, featuresOf(e));
        return found;
      });
      writeFileSync(join(out, "judgments.jsonl"), jsonl(judgments));
      manifest.judgments = stats;
      console.log(`judgments: ${stats.judgments} by ${stats.raters} raters on ${stats.pairs} pairs; ${stats.exported} written, ${stats.noLongerEligible} left out (no longer an eligible option)`);
    }

    if (wantEvents) {
      let ring;
      try {
        ring = parseKeyring(process.env.HEALTH_DATA_KEYS, process.env.HEALTH_DATA_KEY);
      } catch (e) {
        console.error((e as Error).message);
        return 2;
      }
      const rows = await withSystem(h.db, (tx) => tx.select().from(schema.recEvents));
      const { events, stats } = exportEvents(
        rows,
        (userId, enc) => {
          try {
            const v = JSON.parse(decrypt(enc, ring, `rec:${userId}`)) as unknown;
            return v && typeof v === "object" && !Array.isArray(v) && FEATURE_NAMES.every((n) => n in (v as object)) ? (v as Features) : null;
          } catch {
            return null;
          }
        },
        { minPeople, newId: randomUUID },
      );
      writeFileSync(join(out, "events.jsonl"), jsonl(events));
      manifest.events = { ...stats, minPeople };
      console.log(`events: ${stats.rows} rows in ${stats.impressions} impressions from ${stats.people} people`);
      console.log(`  left out: ${stats.rare} impressions in ${stats.rareCombinations} condition combinations shared by fewer than ${minPeople} people; ${stats.unreadable} with no readable features`);
      console.log("  This folder holds personal data. Delete it when the model is trained.");
    }

    writeFileSync(join(out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(`written to ${out}`);
    return 0;
  } finally {
    await h.close();
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    const msg = e instanceof Error ? (e.message.split(/\r?\n/)[0] ?? "error") : "error";
    console.error(`export failed: ${msg.replace(/postgres(ql)?:\/\/[^\s]+/g, "postgres://…")}`);
    process.exit(2);
  },
);
