/**
 * Restore-drill verifier (docs/runbooks/restore-drill.md). READ-ONLY.
 *
 *   # 1. Baseline from the source database (production, read-only role) at backup time:
 *   DATABASE_URL=<source> npm run restore:verify -w @nutrilens/web -- --counts-out baseline.json
 *   # 2. Check the restored scratch copy against it:
 *   DATABASE_URL=<scratch> HEALTH_DATA_KEY=<prod key> npm run restore:verify -w @nutrilens/web -- --compare baseline.json --sample 25
 *
 * What it checks:
 *  - every migration the app knows about is recorded in _migrations;
 *  - row counts for every table in ALL_TABLES (packages/db), compared with the baseline;
 *  - encrypted columns still decrypt with the keyring (HEALTH_DATA_KEYS and/or HEALTH_DATA_KEY): N random health profiles, scan
 *    snapshots and MFA secrets. It reports success COUNTS only and never prints any decrypted
 *    value, user id, email or phone number.
 *
 * Key rotation: `--require-key k2` also fails if any sampled value was written with another key
 * (docs/runbooks/key-rotation.md). For exact counts use `npm run data:rekey -- --dry-run`.
 *
 * Row-level security: personal tables use FORCE ROW LEVEL SECURITY, so a plain count by a
 * non-superuser sees 0 rows. The script counts tables that allow background jobs in system
 * mode, and consents / health_profiles (owner-only policies) one user at a time.
 *
 * Exit codes: 0 all checks passed, 1 a check failed, 2 the script could not run.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { ALL_TABLES, connect, MIGRATIONS, RLS_TABLES, schema, sql, withSystem, withUser, type Db } from "@nutrilens/db";
import { decrypt, keyIdOf, parseKeyring, type Keyring } from "../../apps/web/src/server/crypto";

const OWNER_ONLY = new Set<string>(["consents", "health_profiles"]);

const rowsOf = <T>(r: unknown): T[] => ((r as { rows?: T[] }).rows ?? (r as T[])) as T[];

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function canBypassRls(db: Db): Promise<boolean> {
  const [r] = rowsOf<{ s: boolean; b: boolean }>(await db.execute(sql`SELECT rolsuper AS s, rolbypassrls AS b FROM pg_roles WHERE rolname = current_user`));
  return !!(r?.s || r?.b);
}

async function count(db: Db, table: string, bypass: boolean): Promise<{ n: number; method: string }> {
  const q = sql.raw(`SELECT count(*)::bigint AS n FROM "${table}"`);
  if (bypass || !(RLS_TABLES as readonly string[]).includes(table)) {
    const [r] = rowsOf<{ n: string }>(await db.execute(q));
    return { n: Number(r?.n ?? 0), method: "direct" };
  }
  if (!OWNER_ONLY.has(table)) {
    const [r] = await withSystem(db, async (tx) => rowsOf<{ n: string }>(await tx.execute(q)));
    return { n: Number(r?.n ?? 0), method: "system mode" };
  }
  const ids = rowsOf<{ id: string }>(await db.execute(sql`SELECT id::text AS id FROM users`));
  let n = 0;
  for (const { id } of ids) {
    const [r] = await withUser(db, id, async (tx) => rowsOf<{ n: string }>(await tx.execute(q)));
    n += Number(r?.n ?? 0);
  }
  return { n, method: `per user (${ids.length} users)` };
}

interface Sample {
  checked: number;
  ok: number;
  /** Sampled values per key id (key rotation: --require-key). */
  byKey: Record<string, number>;
}

const newSample = (): Sample => ({ checked: 0, ok: 0, byKey: {} });

function check(s: Sample, enc: string, key: Keyring, aad: string, json: boolean) {
  s.checked++;
  if (tryDecrypt(enc, key, aad, json)) s.ok++;
  const id = keyIdOf(enc) ?? "unknown";
  s.byKey[id] = (s.byKey[id] ?? 0) + 1;
}

function tryDecrypt(enc: string, key: Keyring, aad: string, json: boolean): boolean {
  try {
    const plain = decrypt(enc, key, aad);
    if (!json) return plain.length > 0;
    const v = JSON.parse(plain) as unknown;
    return typeof v === "object" && v !== null;
  } catch {
    return false;
  }
}

async function sampleHealth(db: Db, key: Keyring, n: number, bypass: boolean): Promise<Sample> {
  const s = newSample();
  if (bypass) {
    const rows = rowsOf<{ u: string; e: string }>(await db.execute(sql`SELECT user_id::text AS u, data_enc AS e FROM health_profiles ORDER BY random() LIMIT ${n}`));
    for (const r of rows) {
      check(s, r.e, key, `health:${r.u}`, true);
    }
    return s;
  }
  // Owner-only policy: look users up one at a time, in random order, until N profiles are found.
  const ids = rowsOf<{ id: string }>(await db.execute(sql`SELECT id::text AS id FROM users ORDER BY random() LIMIT ${Math.max(n * 50, 500)}`));
  for (const { id } of ids) {
    if (s.checked >= n) break;
    const [row] = await withUser(db, id, (tx) => tx.select({ e: schema.healthProfiles.dataEnc }).from(schema.healthProfiles).limit(1));
    if (!row) continue;
    check(s, row.e, key, `health:${id}`, true);
  }
  return s;
}

async function sampleScans(db: Db, key: Keyring, n: number): Promise<Sample> {
  const s = newSample();
  const rows = await withSystem(db, async (tx) =>
    rowsOf<{ u: string; e: string }>(await tx.execute(sql`SELECT user_id::text AS u, result_enc AS e FROM scans WHERE result_enc IS NOT NULL ORDER BY random() LIMIT ${n}`)),
  );
  for (const r of rows) {
    check(s, r.e, key, `scan:${r.u}`, true);
  }
  return s;
}

async function sampleMfa(db: Db, key: Keyring, n: number): Promise<Sample> {
  const s = newSample();
  const rows = rowsOf<{ u: string; e: string }>(await db.execute(sql`SELECT id::text AS u, mfa_secret_enc AS e FROM users WHERE mfa_secret_enc IS NOT NULL ORDER BY random() LIMIT ${n}`));
  for (const r of rows) {
    check(s, r.e, key, `mfa:${r.u}`, false);
  }
  return s;
}

async function main(): Promise<number> {
  const url = process.env.DATABASE_URL;
  const dataDir = process.env.DATABASE_DIR;
  if (!url && !dataDir) {
    console.error("Set DATABASE_URL (the database to check) or DATABASE_DIR (a PGlite copy).");
    return 2;
  }
  const sampleN = Math.min(Math.max(Number(arg("--sample") ?? 25) || 25, 1), 1000);
  const countsOut = arg("--counts-out");
  const comparePath = arg("--compare");
  const requireKey = arg("--require-key");
  let key: Keyring | null = null;
  if (process.env.HEALTH_DATA_KEYS || process.env.HEALTH_DATA_KEY) {
    try {
      key = parseKeyring(process.env.HEALTH_DATA_KEYS, process.env.HEALTH_DATA_KEY);
    } catch (e) {
      console.error((e as Error).message);
      return 2;
    }
  }

  const h = await connect({ url, dataDir });
  let failed = false;
  const fail = (msg: string) => {
    failed = true;
    console.log(`FAIL  ${msg}`);
  };
  const pass = (msg: string) => console.log(`ok    ${msg}`);
  try {
    const db = h.db;
    const bypass = await canBypassRls(db);
    console.log(`Connected (${h.kind}). Row-level security bypass: ${bypass ? "yes" : "no (counting personal tables in system / per-user mode)"}`);

    // 1. Migrations
    const applied = new Set(rowsOf<{ name: string }>(await db.execute(sql`SELECT name FROM _migrations`)).map((r) => r.name));
    const missing = MIGRATIONS.map((m) => m.name).filter((m) => !applied.has(m));
    if (missing.length) fail(`migrations missing: ${missing.join(", ")}`);
    else pass(`all ${MIGRATIONS.length} migrations recorded`);

    // 2. Row counts
    const counts: Record<string, number> = {};
    for (const t of ALL_TABLES) {
      try {
        const c = await count(db, t, bypass);
        counts[t] = c.n;
        console.log(`      ${t.padEnd(18)} ${String(c.n).padStart(9)}  (${c.method})`);
      } catch (e) {
        fail(`${t}: could not count (${e instanceof Error ? e.message.split("\n")[0] : "error"})`);
      }
    }
    if (countsOut) {
      writeFileSync(countsOut, JSON.stringify({ takenAt: new Date().toISOString(), counts }, null, 2));
      pass(`baseline written to ${countsOut}`);
    }
    if (comparePath) {
      const base = JSON.parse(readFileSync(comparePath, "utf8")) as { takenAt: string; counts: Record<string, number> };
      // Tables that legitimately change between the baseline and the restore point.
      const volatile = new Set(["rate_limits", "sessions", "jobs", "outbox", "audit_log", "analytics_daily", "lookup_stats", "lookup_misses", "auth_tokens"]);
      for (const t of ALL_TABLES) {
        const a = base.counts[t];
        const b = counts[t];
        if (a === undefined || b === undefined) continue;
        if (a === b) pass(`${t}: ${b} rows, same as baseline`);
        else if (volatile.has(t) && b >= a * 0.9) pass(`${t}: ${b} rows vs ${a} in baseline (volatile table, within 10%)`);
        else fail(`${t}: ${b} rows vs ${a} in baseline (${comparePath}, ${base.takenAt})`);
      }
    }

    // 3. Data freshness (restore point), no personal data
    const [fresh] = rowsOf<{ a: string | null; s: string | null }>(
      await db.execute(sql`SELECT (SELECT max(created_at)::text FROM audit_log) AS a, (SELECT max(created_at)::text FROM products) AS s`),
    );
    console.log(`      newest audit entry: ${fresh?.a ?? "none"}; newest product: ${fresh?.s ?? "none"}`);

    // 4. Decryptability
    if (!key) {
      fail("HEALTH_DATA_KEYS / HEALTH_DATA_KEY not set: decryption not checked (the drill needs it)");
    } else {
      const checks: [string, Sample][] = [
        ["health profiles", await sampleHealth(db, key, sampleN, bypass)],
        ["scan snapshots", await sampleScans(db, key, sampleN)],
        ["MFA secrets", await sampleMfa(db, key, sampleN)],
      ];
      for (const [label, s] of checks) {
        if (s.checked === 0) console.log(`      ${label}: none to check`);
        else if (s.ok === s.checked) pass(`${label}: ${s.ok}/${s.checked} sampled rows decrypt`);
        else fail(`${label}: only ${s.ok}/${s.checked} sampled rows decrypt (wrong key, or data damaged)`);
        if (s.checked) console.log(`      ${label} by key id: ${Object.entries(s.byKey).map(([k, n]) => `${k}=${n}`).join(", ")}`);
        // Key rotation: after re-encryption, nothing sampled may still use an older key.
        if (requireKey) {
          const older = s.checked - (s.byKey[requireKey] ?? 0);
          if (older) fail(`${label}: ${older}/${s.checked} sampled rows still use a key other than ${requireKey}`);
          else if (s.checked) pass(`${label}: all sampled rows use ${requireKey}`);
        }
      }
      // Without at least one checked profile the drill proves nothing about health data.
      if (checks[0]![1].checked === 0 && (counts.health_profiles ?? 0) > 0) fail("health profiles exist but none could be sampled");
    }
  } finally {
    await h.close();
  }
  console.log(failed ? "\nRESTORE CHECK FAILED" : "\nRESTORE CHECK PASSED");
  return failed ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    const cause = e instanceof Error && e.cause instanceof Error ? ` ${e.cause.message}` : "";
    const msg = e instanceof Error ? (e.message.split(/\r?\n/)[0] ?? "error") : "error";
    console.error(`verify-restore failed: ${`${msg}${cause}`.replace(/postgres(ql)?:\/\/[^\s]+/g, "postgres://…")}`);
    process.exit(2);
  },
);
