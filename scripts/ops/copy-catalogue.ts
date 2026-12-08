/**
 * Copies the product catalogue from one database to another: for go-live, from the local
 * development database (PGlite) to the hosted Postgres (docs/runbooks/go-live-vercel-supabase.md).
 *
 * Copied: categories, products and all their versions, rules versions, the removed and restored
 * product lists, label readings and avoid-word meanings. None of these hold personal data.
 * Not copied: accounts, sessions, health profiles, history, submissions, reports, photos, jobs,
 * the audit log, and demo products (production never shows them).
 *
 *   SOURCE_DATABASE_DIR=apps/web/.data/dev TARGET_DATABASE_URL=<db> npx tsx scripts/ops/copy-catalogue.ts           (dry run: counts only)
 *   SOURCE_DATABASE_DIR=apps/web/.data/dev TARGET_DATABASE_URL=<db> npx tsx scripts/ops/copy-catalogue.ts --apply
 *
 * SOURCE_DATABASE_URL / TARGET_DATABASE_DIR work too. The target must already be migrated to the
 * same point as the source (npm run db:migrate). Everything is written in one transaction: it
 * all arrives or nothing does. Rows the target already has are left as they are, so a second run
 * adds nothing; a target that already has products needs --merge to say that is intended.
 *
 * Stop the dev server first when reading its PGlite folder: PGlite allows one process at a time.
 */
import { connect, sql, type Db, type Tx } from "@nutrilens/db";

const BATCH = 200;

interface Step {
  table: string;
  /** SQL condition on the source rows (alias t), or none for all rows. */
  where?: string;
  /** Columns pointing at rows of the same table: written in a second pass, once every row exists. */
  later?: string[];
  key: string;
}

const NOT_DEMO = "NOT EXISTS (SELECT 1 FROM products p WHERE p.id = t.product_id AND p.is_demo)";
const STEPS: Step[] = [
  { table: "categories", later: ["parent_id"], key: "id" },
  // products.current_version_id is checked at commit (deferred), after the versions are in.
  { table: "products", where: "NOT t.is_demo", later: ["merged_into_id"], key: "id" },
  { table: "product_versions", where: NOT_DEMO, key: "id" },
  { table: "rules_versions", key: "id" },
  { table: "removed_products", key: "product_id" },
  { table: "restored_products", key: "product_id" },
  { table: "label_readings", key: "text_hash" },
  { table: "avoid_word_meanings", key: "word" },
];

type Rows<T> = { rows: T[] };
const rowsOf = <T>(r: unknown) => (r as Rows<T>).rows;

async function count(db: Db | Tx, table: string, where?: string): Promise<number> {
  const r = await db.execute(sql.raw(`SELECT count(*)::int AS n FROM ${table} t${where ? ` WHERE ${where}` : ""}`));
  return rowsOf<{ n: number }>(r)[0]!.n;
}

async function migrations(db: Db): Promise<string[]> {
  try {
    return rowsOf<{ name: string }>(await db.execute(sql`SELECT name FROM _migrations ORDER BY name`)).map((r) => r.name);
  } catch {
    return [];
  }
}

/** Rows as JSON, so every type (timestamps, jsonb, numbers) travels as text Postgres itself wrote. */
async function read(db: Db, step: Step, offset: number): Promise<Record<string, unknown>[]> {
  const r = await db.execute(
    sql.raw(`SELECT to_jsonb(t) AS row FROM ${step.table} t${step.where ? ` WHERE ${step.where}` : ""} ORDER BY t.${step.key} LIMIT ${BATCH} OFFSET ${offset}`),
  );
  return rowsOf<{ row: Record<string, unknown> | string }>(r).map((x) => (typeof x.row === "string" ? JSON.parse(x.row) : x.row));
}

async function copyStep(source: Db, tx: Tx, step: Step): Promise<{ read: number; added: number }> {
  const before = await count(tx, step.table);
  let total = 0;
  const links: Record<string, unknown>[] = [];
  for (let offset = 0; ; offset += BATCH) {
    const batch = await read(source, step, offset);
    if (!batch.length) break;
    total += batch.length;
    const first = batch.map((row) => {
      const copy = { ...row };
      for (const col of step.later ?? []) {
        if (copy[col] != null) links.push({ [step.key]: row[step.key], [col]: row[col] });
        copy[col] = null;
      }
      return copy;
    });
    await tx.execute(
      sql`INSERT INTO ${sql.raw(step.table)} SELECT * FROM jsonb_populate_recordset(null::${sql.raw(step.table)}, ${JSON.stringify(first)}::jsonb) ON CONFLICT DO NOTHING`,
    );
  }
  for (const col of step.later ?? []) {
    const rows = links.filter((l) => col in l);
    for (let i = 0; i < rows.length; i += BATCH) {
      // Only where the target row has no link yet and the row it points at exists there.
      await tx.execute(
        sql`UPDATE ${sql.raw(step.table)} t SET ${sql.raw(col)} = s.${sql.raw(col)}
              FROM jsonb_populate_recordset(null::${sql.raw(step.table)}, ${JSON.stringify(rows.slice(i, i + BATCH))}::jsonb) s
             WHERE t.${sql.raw(step.key)} = s.${sql.raw(step.key)} AND t.${sql.raw(col)} IS NULL
               AND EXISTS (SELECT 1 FROM ${sql.raw(step.table)} o WHERE o.${sql.raw(step.key)} = s.${sql.raw(col)})`,
      );
    }
  }
  return { read: total, added: (await count(tx, step.table)) - before };
}

async function main(): Promise<number> {
  const src = { url: process.env.SOURCE_DATABASE_URL, dataDir: process.env.SOURCE_DATABASE_DIR };
  const dst = { url: process.env.TARGET_DATABASE_URL, dataDir: process.env.TARGET_DATABASE_DIR };
  if (!src.url && !src.dataDir) return fail("Set SOURCE_DATABASE_DIR (a PGlite folder) or SOURCE_DATABASE_URL.");
  if (!dst.url && !dst.dataDir) return fail("Set TARGET_DATABASE_URL (or TARGET_DATABASE_DIR for a PGlite folder).");
  if ((src.url && src.url === dst.url) || (src.dataDir && src.dataDir === dst.dataDir)) return fail("Source and target are the same database.");
  const apply = process.argv.includes("--apply");
  const merge = process.argv.includes("--merge");

  const source = await connect(src);
  const target = await connect(dst);
  try {
    const [a, b] = [await migrations(source.db), await migrations(target.db)];
    if (!b.length) return fail("The target has no tables yet: run npm run db:migrate against it first.");
    if (a.join() !== b.join()) {
      const missing = a.filter((n) => !b.includes(n));
      const extra = b.filter((n) => !a.includes(n));
      return fail(`Source and target are at different migrations.${missing.length ? ` Target lacks: ${missing.join(", ")}.` : ""}${extra.length ? ` Source lacks: ${extra.join(", ")}.` : ""}`);
    }

    console.log("table".padEnd(22), "source".padStart(7), "target".padStart(7));
    for (const s of STEPS) {
      console.log(s.table.padEnd(22), String(await count(source.db, s.table, s.where)).padStart(7), String(await count(target.db, s.table)).padStart(7));
    }
    const demo = await count(source.db, "products", "t.is_demo");
    if (demo) console.log(`(${demo} demo products and their versions are left out.)`);

    if (!apply) {
      console.log("\nDry run: nothing written. Add --apply to copy.");
      return 0;
    }
    if ((await count(target.db, "products")) > 0 && !merge) {
      return fail("The target already has products. Add --merge to add the missing rows and leave existing ones as they are.");
    }

    const result = await target.db.transaction(async (tx) => {
      const out: Record<string, { read: number; added: number }> = {};
      for (const s of STEPS) out[s.table] = await copyStep(source.db, tx, s);
      // Every product must end up with its live version, or the app would show a product with no data.
      const orphans = await count(tx, "products", "t.current_version_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM product_versions v WHERE v.id = t.current_version_id)");
      if (orphans) throw new Error(`${orphans} products would point at a version that was not copied; nothing written.`);
      await tx.execute(
        sql`INSERT INTO audit_log (actor_id, action, target, metadata) VALUES (NULL, 'catalogue.copied', 'catalogue', ${JSON.stringify(
          Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.added])),
        )}::jsonb)`,
      );
      return out;
    });

    console.log("\nCopied:");
    for (const [table, r] of Object.entries(result)) console.log(" ", table.padEnd(22), `${r.added} added of ${r.read} read`);
    return 0;
  } finally {
    await source.close();
    await target.close();
  }
}

function fail(message: string): number {
  console.error(message);
  return 2;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    // The database's own reason first: the message after it is the whole query with its parameters.
    const cause = e instanceof Error && e.cause instanceof Error ? e.cause.message : "";
    if (cause) console.error(`Database error: ${cause}`);
    console.error(e instanceof Error ? e.message.slice(0, 1500) : e);
    process.exit(1);
  },
);
