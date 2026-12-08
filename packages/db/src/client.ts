import { sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { MIGRATIONS } from "./migrations";
import * as schema from "./schema";

export type Schema = typeof schema;
export type Db = PgDatabase<PgQueryResultHKT, Schema>;
/** A transaction handle (same query API as Db). */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface DbHandle {
  db: Db;
  kind: "postgres" | "pglite";
  close(): Promise<void>;
}

/**
 * Production: DATABASE_URL → node-postgres pool.
 * Development / tests: PGlite (Postgres in WebAssembly) in `dataDir`, or in memory if omitted.
 */
/**
 * Pool settings from the environment.
 * - DATABASE_POOL_MAX: connections per server process. On a serverless host every instance has
 *   its own pool, so the default there is small (3) and the database's own pooler does the
 *   sharing; on a long-lived server it is 10.
 * - DATABASE_SSL_CA: the database's CA certificate (PEM text; a literal "\n" is read as a line
 *   break), for hosts whose certificate isn't signed by a public authority (Supabase). The
 *   connection is then encrypted and the server verified against that certificate.
 */
export function poolOptions(env: Readonly<Record<string, string | undefined>> = process.env): {
  max: number;
  idleTimeoutMillis: number;
  ssl?: { ca: string; rejectUnauthorized: true };
} {
  const asked = Number(env.DATABASE_POOL_MAX);
  const serverless = env.VERCEL === "1";
  const max = Number.isInteger(asked) && asked >= 1 && asked <= 100 ? asked : serverless ? 3 : 10;
  const ca = (env.DATABASE_SSL_CA ?? "").split("\\n").join("\n").trim();
  return { max, idleTimeoutMillis: serverless ? 10_000 : 30_000, ...(ca ? { ssl: { ca, rejectUnauthorized: true as const } } : {}) };
}

/** True when a connection string points at this machine. */
export function isLoopbackUrl(url: string): boolean {
  try {
    return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

export async function connect(opts: { url?: string; dataDir?: string } = {}): Promise<DbHandle> {
  if (opts.url) {
    const { Pool } = await import("pg");
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const { ssl, ...rest } = poolOptions();
    // DATABASE_SSL_CA belongs to the hosted database. A database on this machine (the go-live
    // catalogue copy reads the local one and writes the hosted one) is reached without it.
    const pool = new Pool({ connectionString: opts.url, ...rest, ...(ssl && !isLoopbackUrl(opts.url) ? { ssl } : {}) });
    return { db: drizzle(pool, { schema }) as unknown as Db, kind: "postgres", close: () => pool.end() };
  }
  const { PGlite } = await import("@electric-sql/pglite");
  const { pg_trgm } = await import("@electric-sql/pglite/contrib/pg_trgm");
  const { drizzle } = await import("drizzle-orm/pglite");
  if (opts.dataDir) {
    const { mkdir } = await import("node:fs/promises");
    const { dirname } = await import("node:path");
    // PGlite creates the data directory itself but not its parents.
    await mkdir(dirname(opts.dataDir), { recursive: true });
  }
  const extensions = { pg_trgm };
  const client = opts.dataDir ? new PGlite(opts.dataDir, { extensions }) : new PGlite({ extensions });
  await client.waitReady;
  return { db: drizzle(client, { schema }) as unknown as Db, kind: "pglite", close: () => client.close() };
}

/**
 * Splits a migration into single statements (drivers run one per prepared query).
 * Respects dollar-quoted bodies ($$ … $$, $fn$ … $fn$), quotes and -- comments.
 */
export function splitSql(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  let dollar: string | null = null;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (dollar) {
      if (text.startsWith(dollar, i)) {
        cur += dollar;
        i += dollar.length - 1;
        dollar = null;
      } else cur += c;
      continue;
    }
    if (quote) {
      cur += c;
      if (c === quote) quote = null;
      continue;
    }
    if (c === "-" && text[i + 1] === "-") {
      const end = text.indexOf("\n", i);
      i = end === -1 ? text.length : end;
      cur += "\n";
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      cur += c;
      continue;
    }
    if (c === "$") {
      const m = /^\$[A-Za-z_]*\$/.exec(text.slice(i));
      if (m) {
        dollar = m[0];
        cur += dollar;
        i += dollar.length - 1;
        continue;
      }
    }
    if (c === ";") {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Applies pending migrations in order, each in its own transaction. Safe to run repeatedly. */
export async function migrate(db: Db): Promise<string[]> {
  await db.execute(sql`CREATE TABLE IF NOT EXISTS _migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
  const done = new Set(
    ((await db.execute(sql`SELECT name FROM _migrations`)) as unknown as { rows: { name: string }[] }).rows.map((r) => r.name),
  );
  const applied: string[] = [];
  for (const m of MIGRATIONS) {
    if (done.has(m.name)) continue;
    await db.transaction(async (tx) => {
      for (const stmt of splitSql(m.sql)) await tx.execute(sql.raw(stmt));
      await tx.execute(sql`INSERT INTO _migrations (name) VALUES (${m.name})`);
    });
    applied.push(m.name);
  }
  return applied;
}

/**
 * Runs `fn` with row-level security scoped to one user (loophole W9, second layer).
 * Inside, queries on consents / health_profiles / scans can only see that user's rows.
 */
export async function withUser<T>(db: Db, userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) throw new Error("withUser: invalid user id");
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.user_id', ${userId}, true)`);
    await tx.execute(sql`SET LOCAL ROLE nutrilens_app`);
    return fn(tx);
  });
}

/**
 * Staff access to submissions, reports and photos (review queue). Postgres checks that the id
 * really belongs to a reviewer or admin (app_is_staff()), so a forged id sees nothing.
 */
export async function withStaff<T>(db: Db, staffId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!/^[0-9a-f-]{36}$/i.test(staffId)) throw new Error("withStaff: invalid staff id");
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.staff_id', ${staffId}, true)`);
    await tx.execute(sql`SET LOCAL ROLE nutrilens_app`);
    return fn(tx);
  });
}

/** Background jobs (OCR, retention). Never call this from a request handler. */
export async function withSystem<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.system', 'on', true)`);
    await tx.execute(sql`SET LOCAL ROLE nutrilens_app`);
    return fn(tx);
  });
}
