/**
 * Re-encrypts health profiles, stored results and MFA secrets with the current health data key
 * (docs/runbooks/key-rotation.md, finding F-04).
 *
 *   # See how many values use each key (changes nothing):
 *   DATABASE_URL=<db> HEALTH_DATA_KEYS="k2:<new>,k1:<old>" npm run data:rekey -w @nutrilens/web -- --dry-run
 *   # Re-encrypt (safe to stop and run again; --after <id> resumes from the last printed position):
 *   DATABASE_URL=<db> HEALTH_DATA_KEYS="k2:<new>,k1:<old>" npm run data:rekey -w @nutrilens/web
 *
 * Prints counts only. Exit codes: 0 done (nothing failed), 1 some values couldn't be decrypted
 * (wrong or missing old key), 2 the script could not run.
 */
import { connect } from "@nutrilens/db";
import { parseKeyring } from "../../apps/web/src/server/crypto";
import { rekeyAll } from "../../apps/web/src/server/rekey-core";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<number> {
  const url = process.env.DATABASE_URL;
  const dataDir = process.env.DATABASE_DIR;
  if (!url && !dataDir) {
    console.error("Set DATABASE_URL (or DATABASE_DIR for a PGlite copy).");
    return 2;
  }
  let ring;
  try {
    ring = parseKeyring(process.env.HEALTH_DATA_KEYS, process.env.HEALTH_DATA_KEY);
  } catch (e) {
    console.error((e as Error).message);
    return 2;
  }
  const dryRun = process.argv.includes("--dry-run");
  const after = arg("--after") ?? null;
  if (after && !/^[0-9a-f-]{36}$/i.test(after)) {
    console.error("--after must be a user id printed by an earlier run.");
    return 2;
  }
  const h = await connect({ url, dataDir });
  try {
    console.log(`${dryRun ? "Dry run" : "Re-encrypting"} with current key ${ring.current} (keyring: ${[...ring.keys.keys()].join(", ")})`);
    const r = await rekeyAll(h.db, ring, { dryRun, after });
    console.log(`users: ${r.users}`);
    console.log(`values by key id (before): ${Object.entries(r.byKey).map(([k, n]) => `${k}=${n}`).join(", ") || "none"}`);
    if (!dryRun) console.log(`re-encrypted: ${r.rewritten}`);
    if (r.failed) console.log(`FAILED to decrypt: ${r.failed} (add the key they were written with to HEALTH_DATA_KEYS)`);
    if (r.last) console.log(`last position: ${r.last}`);
    return r.failed ? 1 : 0;
  } finally {
    await h.close();
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    const msg = e instanceof Error ? (e.message.split(/\r?\n/)[0] ?? "error") : "error";
    console.error(`rekey failed: ${msg.replace(/postgres(ql)?:\/\/[^\s]+/g, "postgres://…")}`);
    process.exit(2);
  },
);
