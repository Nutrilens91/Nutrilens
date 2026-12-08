// Vercel build step for apps/web (see apps/web/vercel.json).
//
// A production deployment first brings the database up to date, then builds. Preview and
// development builds never touch the database: they would otherwise migrate production from an
// unmerged branch. Set MIGRATE_ON_BUILD=0 to skip the migration (and run `npm run db:migrate`
// yourself), or DIRECT_DATABASE_URL to migrate over a direct connection instead of the pooler.
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

function run(args, env = process.env) {
  const r = spawnSync(npm, args, { cwd: root, stdio: "inherit", env, shell: process.platform === "win32" });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

const production = process.env.VERCEL_ENV === "production";
if (production && process.env.MIGRATE_ON_BUILD !== "0") {
  const url = process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL;
  if (url) {
    console.log("vercel-build: applying database migrations");
    run(["run", "db:migrate"], { ...process.env, DATABASE_URL: url });
  } else {
    // A first deployment before the database exists: the start page, the legal and help pages
    // and the sign-in forms are served; everything that reads data answers with an error until
    // DATABASE_URL and the other required settings are added (README > Environment variables).
    console.warn("vercel-build: WARNING: DATABASE_URL is not set for Production. Building anyway; the catalogue, search, scanning and accounts will not work until it is set.");
  }
} else {
  console.log(`vercel-build: skipping migrations (${production ? "MIGRATE_ON_BUILD=0" : `VERCEL_ENV=${process.env.VERCEL_ENV ?? "unset"}`})`);
}

run(["run", "build", "-w", "@nutrilens/web"]);
