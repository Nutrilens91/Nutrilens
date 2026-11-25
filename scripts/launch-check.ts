/**
 * Launch-gate check for CI / release pipelines.
 *
 *   DATABASE_URL=postgres://readonly@… npm run launch:check -w @nutrilens/web
 *   DATABASE_URL=…                      npm run launch:check -w @nutrilens/web -- --json
 *   DATABASE_URL=…                      npm run launch:check -w @nutrilens/web -- --plan-only
 *
 * Prints every gate (same logic as /admin/launch) and exits:
 *   0  every gate checked is met
 *   1  at least one gate is not met or unknown
 *   2  the check itself failed (no database, bad arguments)
 *
 * Read-only: it never migrates or writes. Use a read-only database role in CI.
 * Locally (PGlite) set DATABASE_DIR to a COPY of the data directory, or stop `npm run dev`
 * first: PGlite allows only one process to open a data directory.
 */
import { connect } from "@nutrilens/db";
import { evaluateGates, formatReport } from "../apps/web/src/server/launch-gates-core";

async function main(): Promise<number> {
  const args = new Set(process.argv.slice(2));
  for (const a of args) {
    if (!["--json", "--plan-only"].includes(a)) {
      console.error(`Unknown argument ${a}. Use --json and/or --plan-only.`);
      return 2;
    }
  }
  const url = process.env.DATABASE_URL;
  const dataDir = process.env.DATABASE_DIR;
  if (!url && !dataDir) {
    console.error("Set DATABASE_URL (Postgres) or DATABASE_DIR (a copy of a PGlite data directory).");
    return 2;
  }
  const h = await connect({ url, dataDir });
  try {
    const report = await evaluateGates(h.db);
    if (args.has("--plan-only")) {
      report.gates = report.gates.filter((g) => g.planGate);
      report.allMet = report.planGatesMet;
    }
    console.log(args.has("--json") ? JSON.stringify(report, null, 2) : formatReport(report));
    return report.allMet ? 0 : 1;
  } finally {
    await h.close();
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    // Connection strings can contain passwords: print the message only, never the URL.
    const cause = e instanceof Error && e.cause instanceof Error ? e.cause.message : "";
    const msg = e instanceof Error ? (e.message.split(/\r?\n/)[0] ?? "error") : "error";
    const hint = /does not exist/.test(cause) ? " (the database is missing tables: run `npm run db:migrate` against it first)" : "";
    console.error(`launch:check failed: ${`${msg} ${cause}`.replace(/postgres(ql)?:\/\/[^\s]+/g, "postgres://…").trim()}${hint}`);
    process.exit(2);
  },
);
