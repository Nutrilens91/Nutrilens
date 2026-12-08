#!/usr/bin/env node
/**
 * The recommender stack on one development machine, without Docker (docs/recommender.md).
 *
 *   npm run rec:dev                      set up whatever is missing, then run Postgres and the service (Ctrl+C stops both)
 *   npm run rec:dev -- --app             the same, and the app too (`npm run dev`), all in this one window
 *   npm run rec:dev -- --setup-only      set up, check, and stop
 *   npm run rec:dev -- admin [email]     make an account in the Postgres database an admin
 *   npm run rec:dev -- import-popular    add well-known Nigerian products from Foodinfo, within the month's lookups
 *   npm run rec:dev -- foodinfo-page [N] [country|all]   add one page (100) of Foodinfo's list; only products made in Nigeria unless told otherwise
 *   npm run rec:dev -- train-ranker      export the staff judgments, train a ranker, promote it if it beats the rule sort
 *   npm run rec:dev -- audit             check every option the live model orders against the rules (the start window must be open)
 *   npm run rec:dev -- off               point the app back at the embedded database and the rule sort
 *
 * What "set up" does, each step only when it is needed:
 *   1. starts a real Postgres 17 from the embedded-postgres package (data in apps/web/.data/rec-dev/pg),
 *      or uses the one an earlier run left up;
 *   2. applies the migrations;
 *   3. copies the catalogue from the embedded dev database (scripts/ops/copy-catalogue.ts: products,
 *      versions, categories, rules versions; never accounts, profiles or history). The app must be
 *      stopped for this one copy: the script waits until it is;
 *   4. gives the two recommender database roles a password;
 *   5. makes sure the Python environment in services/recommender has what the jobs need;
 *   6. trains and promotes the baseline substitutes model when no substitutes model is live;
 *   7. runs the nightly job (product_neighbours, category suggestions);
 *   8. writes a marked block of settings to apps/web/.env.local (DATABASE_URL, RECOMMENDER=ml, the
 *      service address and secret, a provisional similarity floor);
 *   9. starts the service on 127.0.0.1 and checks it.
 *
 * Passwords and the service secret are made up here and kept in apps/web/.data/rec-dev/secrets.json
 * (ignored by git). Nothing in this file is for production.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const WEB = path.join(ROOT, "apps", "web");
const SERVICE = path.join(ROOT, "services", "recommender");
const STATE = path.join(WEB, ".data", "rec-dev");
const PG_DIR = path.join(STATE, "pg");
const PGLITE_DIR = path.join(WEB, ".data", "dev");
const ENV_FILE = path.join(WEB, ".env.local");
const MODEL_DIR = path.join(SERVICE, "artifacts");
const PG_PORT = Number(process.env.REC_PG_PORT ?? 54329);
const SERVICE_PORT = Number(process.env.REC_SERVICE_PORT ?? 8100);
const APP_PORT = Number(process.env.PORT ?? 3000);
const DB_NAME = "nutrilens";
/**
 * Provisional. A neighbour from another category is a candidate only at or above this. It comes
 * from the baseline model on the dev catalogue (2026-12-05): above 0.8 about nine neighbours in ten
 * share the product's category. Choose the real value from the staff judgments.
 */
const MIN_SIMILARITY = "0.8";
const BEGIN = "# >>> recommender dev (scripts/dev/rec-up.mjs; `npm run rec:dev -- off` removes this block) >>>";
const END = "# <<< recommender dev <<<";
const WIN = process.platform === "win32";
const require = createRequire(path.join(ROOT, "package.json"));

let LOG = path.join(STATE, "last-run.log");
let logging = false;
/** Details for whoever reads the log afterwards; not shown in the window. */
function note(s) {
  if (!logging) return;
  try {
    fs.appendFileSync(LOG, `    . ${new Date().toISOString().slice(11, 19)} ${s}\n`);
  } catch {
    /* the log is a help, never a reason to stop */
  }
}
/** Copies everything this window prints into apps/web/.data/rec-dev/last-run.log (ignored by git), or the file named. */
function logToFile(name = "last-run.log") {
  LOG = path.join(STATE, name);
  fs.mkdirSync(STATE, { recursive: true });
  fs.writeFileSync(LOG, `rec-up ${new Date().toISOString()} ${process.platform} node ${process.version} args: ${process.argv.slice(2).join(" ")}\n`);
  logging = true;
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream);
    stream.write = (chunk, ...rest) => {
      try {
        fs.appendFileSync(LOG, typeof chunk === "string" ? chunk : Buffer.from(chunk));
      } catch {
        /* as above */
      }
      return write(chunk, ...rest);
    };
  }
}
const say = (s) => console.log(s);
const step = (n, s) => console.log(`\n[${n}] ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function fail(message) {
  console.error(`\nStopped: ${message}`);
  process.exit(1);
}

// ---------------------------------------------------------------------------------------- helpers

function secrets() {
  fs.mkdirSync(STATE, { recursive: true });
  const file = path.join(STATE, "secrets.json");
  let s = {};
  try {
    s = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    /* first run */
  }
  let changed = false;
  for (const k of ["pg", "ro", "jobs", "recommender"]) {
    if (typeof s[k] !== "string" || s[k].length < 32) {
      s[k] = randomBytes(24).toString("hex");
      changed = true;
    }
  }
  if (changed) fs.writeFileSync(file, JSON.stringify(s, null, 2), { mode: 0o600 });
  return s;
}

const url = (user, password) => `postgresql://${user}:${password}@127.0.0.1:${PG_PORT}/${DB_NAME}`;

function portOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: "127.0.0.1" });
    socket.setTimeout(800);
    socket.once("connect", () => (socket.destroy(), resolve(true)));
    socket.once("timeout", () => (socket.destroy(), resolve(false)));
    socket.once("error", () => resolve(false));
  });
}

/** Waits until nothing listens on the app's port. The person stops the app; this never kills it. */
async function waitForAppToStop(why) {
  if (!(await portOpen(APP_PORT))) return;
  say(`  The app is running on port ${APP_PORT}. ${why}`);
  say("  Stop it now: click the terminal (or window) that runs `npm run dev`, press Ctrl+C, and answer Y if it asks.");
  say("  Waiting for it to stop …");
  const until = Date.now() + 20 * 60_000;
  while (await portOpen(APP_PORT)) {
    if (Date.now() > until) throw new Error(`The app on port ${APP_PORT} was still running after 20 minutes. Stop it and run this again.`);
    await sleep(2000);
  }
  await sleep(2000); // let it let go of its files
  say("  The app has stopped. Carrying on.");
}

/** Process ids listening on a local TCP port (empty when they can't be found on this system). */
function listeners(port) {
  const ids = new Set();
  if (WIN) {
    const out = spawnSync("netstat", ["-ano"], { encoding: "utf8" }).stdout ?? "";
    for (const line of out.split(/\r?\n/)) {
      const m = /^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(line);
      if (m && Number(m[1]) === port && Number(m[2]) > 4) ids.add(Number(m[2]));
    }
  } else {
    const lsof = spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" });
    for (const id of (lsof.stdout ?? "").split(/\s+/)) if (/^\d+$/.test(id)) ids.add(Number(id));
    if (!ids.size) {
      const ss = spawnSync("ss", ["-ltnpH", `sport = :${port}`], { encoding: "utf8" }).stdout ?? "";
      for (const m of ss.matchAll(/pid=(\d+)/g)) ids.add(Number(m[1]));
    }
  }
  return [...ids];
}

/**
 * Stops the NutriLens app on the app's port so this window can take over. Only when what answers
 * there is NutriLens; anything else, or a system where the process can't be found, is left to
 * the person (waitForAppToStop).
 */
async function stopRunningApp(why) {
  if (!(await portOpen(APP_PORT))) return;
  const page = await fetch(`http://127.0.0.1:${APP_PORT}/`, { signal: AbortSignal.timeout(20_000) }).then((r) => r.text()).catch((e) => (note(`app page fetch failed: ${e?.message}`), ""));
  const ids = page.includes("NutriLens") ? listeners(APP_PORT) : [];
  note(`port ${APP_PORT} open; page ${page.length} chars, NutriLens: ${page.includes("NutriLens")}; listener ids: ${ids.join(",") || "none"}`);
  if (ids.length) {
    say(`  The NutriLens app is running on port ${APP_PORT}. ${why}`);
    say("  Stopping it; this window starts it again in a moment.");
    for (let round = 0; round < 3 && (await portOpen(APP_PORT)); round++) {
      for (const id of round ? listeners(APP_PORT) : ids) {
        try {
          if (WIN) {
            const k = spawnSync("taskkill", ["/PID", String(id), "/T", "/F"], { encoding: "utf8" });
            note(`taskkill ${id}: exit ${k.status} ${(k.stdout + k.stderr).trim().replace(/\s+/g, " ").slice(0, 300)}`);
          } else process.kill(id, "SIGTERM");
        } catch (e) {
          note(`stopping ${id} failed: ${e?.message}`);
        }
      }
      for (let i = 0; i < 10 && (await portOpen(APP_PORT)); i++) await sleep(1000);
      note(`round ${round}: port ${APP_PORT} open: ${await portOpen(APP_PORT)}`);
    }
    if (!(await portOpen(APP_PORT))) {
      await sleep(2000); // let it let go of its files
      say("  Stopped.");
      return;
    }
  }
  await waitForAppToStop(why);
}

/** Other running copies of this script's start command (not `admin`, `off`, the imports or `train-ranker`), as process ids. */
function otherRuns() {
  const ids = [];
  const keep = (id, command) => {
    if (Number(id) !== process.pid && /rec-up\.mjs/.test(command) && !/rec-up\.mjs["']?\s+(admin|off|import-popular|foodinfo-page|train-ranker|audit)\b/.test(command)) ids.push(Number(id));
  };
  if (WIN) {
    const ps = "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' } | ForEach-Object { [string]$_.ProcessId + '|' + $_.CommandLine }";
    const out = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8", timeout: 30_000 }).stdout ?? "";
    for (const line of out.split(/\r?\n/)) {
      const m = /^(\d+)\|(.*)$/.exec(line.trim());
      if (m) keep(m[1], m[2]);
    }
  } else {
    const out = spawnSync("pgrep", ["-af", "rec-up\\.mjs"], { encoding: "utf8" }).stdout ?? "";
    for (const line of out.split("\n")) {
      const m = /^(\d+)\s+(\S*node\S*\s.*)$/.exec(line.trim());
      if (m) keep(m[1], m[2]);
    }
  }
  return ids;
}

/**
 * The newest start window wins. An earlier one that is still open (perhaps waiting for the app to
 * stop) would otherwise copy and train at the same time as this one, on the same files.
 */
async function takeOver() {
  const others = otherRuns();
  note(`other start windows: ${others.join(",") || "none"}`);
  if (!others.length) return;
  say("An earlier start window is still running. Closing it so this one can take over …");
  for (const id of others) {
    try {
      if (WIN) spawnSync("taskkill", ["/PID", String(id), "/T", "/F"], { stdio: "ignore" });
      else process.kill(id, "SIGINT");
    } catch {
      /* already gone */
    }
  }
  for (let i = 0; i < 15 && otherRuns().length; i++) await sleep(1000);
  await sleep(2000);
}

/** One start window at a time: two would copy and train over each other. */
function takeLock() {
  const file = path.join(STATE, "run.lock");
  try {
    const other = Number(fs.readFileSync(file, "utf8"));
    if (other && other !== process.pid) {
      let alive = true;
      try {
        process.kill(other, 0);
      } catch (e) {
        alive = e?.code === "EPERM";
      }
      if (alive) fail("Another start window is already running this. Use that window, or close it first and start again.");
    }
  } catch {
    /* no lock */
  }
  fs.mkdirSync(STATE, { recursive: true });
  fs.writeFileSync(file, String(process.pid));
  process.on("exit", () => {
    try {
      if (Number(fs.readFileSync(file, "utf8")) === process.pid) fs.unlinkSync(file);
    } catch {
      /* gone */
    }
  });
}

/** Runs a TypeScript file of this repository with tsx, from the repository root. No shell. */
function tsx(args, env = {}, cwd = ROOT) {
  let cli;
  try {
    cli = require.resolve("tsx/cli");
  } catch {
    fail("tsx isn't installed. Run `npm install` in the project folder first.");
  }
  return spawnSync(process.execPath, [cli, ...args], { cwd, env: { ...process.env, ...env }, encoding: "utf8" });
}

const venvPython = () => path.join(SERVICE, ".venv", WIN ? "Scripts" : "bin", WIN ? "python.exe" : "python");

function py(args, env = {}, inherit = false) {
  return spawnSync(venvPython(), args, { cwd: SERVICE, env: { ...process.env, ...env }, encoding: "utf8", stdio: inherit ? "inherit" : "pipe" });
}

function ensurePython() {
  if (!fs.existsSync(venvPython())) {
    const base = [["py", ["-3"]], ["python", []], ["python3", []]].find(([cmd, pre]) => spawnSync(cmd, [...pre, "--version"], { encoding: "utf8" }).status === 0);
    if (!base) fail("Python 3.11 or newer isn't on this machine's PATH. Install it from python.org, then run this again.");
    say("  Creating services/recommender/.venv …");
    const made = spawnSync(base[0], [...base[1], "-m", "venv", ".venv"], { cwd: SERVICE, stdio: "inherit" });
    if (made.status !== 0) fail("Could not create the Python environment.");
  }
  const check = () => py(["-c", "import nutrirec, sklearn, lightgbm, psycopg, fastapi, uvicorn, joblib"]).status === 0;
  if (!check()) {
    say("  Installing the service and what its jobs need (a few minutes the first time) …");
    const r = py(["-m", "pip", "install", "--disable-pip-version-check", "-q", "-e", ".[dev,test]"], {}, true);
    if (r.status !== 0 || !check()) fail("pip could not install the service. Read the lines above; then run this again.");
  }
  const v = py(["-c", "import sys; print('.'.join(map(str, sys.version_info[:3])))"]).stdout.trim();
  say(`  Python ${v}, service installed.`);
}

/**
 * Starts Postgres, or uses this project's own Postgres when an earlier run left it up (a window
 * closed without Ctrl+C can do that). `stop` stops only a server this run started.
 */
async function startPostgres(sec) {
  let EmbeddedPostgres;
  try {
    const m = require("embedded-postgres");
    EmbeddedPostgres = m.default ?? m;
  } catch {
    fail("The embedded-postgres package isn't installed. Run `npm install` in the project folder first.");
  }
  fs.mkdirSync(STATE, { recursive: true });
  const errors = [];
  const pg = new EmbeddedPostgres({
    databaseDir: PG_DIR,
    user: "postgres",
    password: sec.pg,
    port: PG_PORT,
    persistent: true,
    // Without this, Windows gives a new cluster its ANSI code page (WIN1252), which cannot hold every product name.
    initdbFlags: ["--encoding=UTF8"],
    onLog: (m) => void (errors.push(String(m).slice(0, 300)), errors.length > 40 && errors.shift()),
    onError: (e) => void errors.push(String(e).slice(0, 300)),
  });
  let owned = true;
  if (await portOpen(PG_PORT)) {
    const probe = pg.getPgClient("postgres");
    const ours = await probe.connect().then(() => probe.end().then(() => true, () => true), () => false);
    if (!ours) fail(`Port ${PG_PORT} is in use by something that isn't this project's Postgres. Set REC_PG_PORT to another port and run this again.`);
    owned = false;
  } else {
    try {
      if (!fs.existsSync(path.join(PG_DIR, "PG_VERSION"))) await pg.initialise();
      // A start that neither succeeds nor fails (a lock left by a killed server) must not hang this window.
      await Promise.race([pg.start(), sleep(90_000).then(() => Promise.reject(new Error("no answer after 90 seconds")))]);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e ?? "it stopped");
      fail(`Postgres did not start: ${why}\n${errors.join("").trim().split("\n").slice(-8).join("\n")}`);
    }
  }
  const admin = pg.getPgClient("postgres");
  await admin.connect();
  let encoding = (await admin.query("SELECT pg_encoding_to_char(encoding) AS encoding FROM pg_database WHERE datname = $1", [DB_NAME])).rows[0]?.encoding;
  note(`database ${DB_NAME} encoding: ${encoding ?? "(no database yet)"}`);
  if (encoding && encoding !== "UTF8") {
    // A cluster made before initdbFlags above (on Windows: WIN1252). Product names from anywhere in the
    // world don't fit in it, and the catalogue copy fails on the first one that doesn't.
    const held = await withClient(pg, async (c) => {
      const rows = async (table) => ((await c.query("SELECT to_regclass($1) AS t", [`public.${table}`])).rows[0].t ? Number((await c.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n) : 0);
      return { accounts: await rows("users"), products: await rows("products") };
    });
    note(`non-UTF8 database holds ${held.accounts} accounts, ${held.products} products`);
    if (held.accounts || held.products) {
      await admin.end();
      if (owned) await pg.stop().catch(() => {});
      fail(
        `The Postgres database from an earlier run stores text as ${encoding}, which cannot hold every product name.\n` +
          `It holds ${held.accounts} account(s) and ${held.products} product(s), so it was left as it is.\n` +
          "To start again with an empty one: close every NutriLens window, delete the folder apps/web/.data/rec-dev/pg, and run this again.",
      );
    }
    say(`  The database from an earlier run stores text as ${encoding}, which cannot hold every product name.`);
    say("  It holds no accounts and no products, so it is made again as UTF-8.");
    await admin.query(`DROP DATABASE ${DB_NAME} WITH (FORCE)`);
    encoding = undefined;
  }
  // template0 so the encoding can differ from the cluster's own (an older cluster on Windows is WIN1252).
  if (!encoding) await admin.query(`CREATE DATABASE ${DB_NAME} ENCODING 'UTF8' TEMPLATE template0`);
  await admin.end();
  const stop = async () => {
    if (!owned) return;
    try {
      await pg.stop();
    } catch {
      /* already down */
    }
  };
  return { pg, owned, stop };
}

async function withClient(pg, fn) {
  const c = pg.getPgClient(DB_NAME);
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

function readEnvFile() {
  try {
    return fs.readFileSync(ENV_FILE, "utf8");
  } catch {
    return "";
  }
}

function withoutBlock(text) {
  const a = text.indexOf(BEGIN);
  const b = text.indexOf(END);
  if (a < 0 || b < a) return text;
  return (text.slice(0, a).replace(/\n+$/, "\n") + text.slice(b + END.length).replace(/^\n+/, "")).replace(/^\n+$/, "");
}

const hasBlock = () => readEnvFile().includes(BEGIN);

/** "written", "unchanged", or "blocked" when the person's own settings are in the way. */
function writeEnvBlock(sec) {
  const before = readEnvFile();
  const rest = withoutBlock(before);
  const own = rest.split(/\r?\n/).filter((l) => /^\s*(DATABASE_URL|RECOMMENDER|RECOMMENDER_URL|RECOMMENDER_SECRET|RECOMMENDER_MIN_SIMILARITY)\s*=/.test(l));
  if (own.length) {
    say(`  apps/web/.env.local already sets ${own.map((l) => l.split("=")[0].trim()).join(", ")} itself, so it was left alone.`);
    say("  Remove those lines and run this again, or set the values by hand (docs/recommender.md).");
    return "blocked";
  }
  const block = [
    BEGIN,
    `DATABASE_URL=${url("postgres", sec.pg)}`,
    "RECOMMENDER=ml",
    `RECOMMENDER_URL=http://127.0.0.1:${SERVICE_PORT}`,
    `RECOMMENDER_SECRET=${sec.recommender}`,
    "# Provisional: choose it from the staff judgments (docs/recommender.md).",
    `RECOMMENDER_MIN_SIMILARITY=${MIN_SIMILARITY}`,
    END,
  ].join("\n");
  const next = `${rest.replace(/\n*$/, "")}${rest.trim() ? "\n\n" : ""}${block}\n`;
  if (next === before) return "unchanged";
  fs.writeFileSync(ENV_FILE, next);
  return "written";
}

// ---------------------------------------------------------------------------------------- commands

function off() {
  const before = readEnvFile();
  const next = withoutBlock(before);
  if (next === before) say("apps/web/.env.local has no recommender block: nothing to remove.");
  else {
    fs.writeFileSync(ENV_FILE, next);
    say("Removed the recommender block from apps/web/.env.local.");
  }
  say("Restart `npm run dev`: the app is back on the embedded database, with the rule sort.");
  say("The Postgres data in apps/web/.data/rec-dev is kept; `npm run rec:dev` turns it all on again.");
}

async function makeAdmin(sec, asked) {
  const { pg, stop } = await startPostgres(sec);
  let code = 1;
  try {
    const emails = await withClient(pg, async (c) => (await c.query("SELECT email FROM users WHERE email IS NOT NULL ORDER BY created_at DESC")).rows.map((r) => r.email)).catch(() => null);
    const email = (asked ?? "").trim().toLowerCase() || (emails?.length === 1 ? emails[0] : "");
    if (emails === null) {
      say("The Postgres database isn't set up yet. Run `npm run rec:dev -- --app` (or 1-start-everything.cmd) first and wait for \"Ready\".");
    } else if (!emails.length) {
      say("There is no account in the Postgres database yet.");
      if (!hasBlock()) say("The app isn't using it yet either: run `npm run rec:dev -- --app` (or 1-start-everything.cmd) and wait for \"Ready\".");
      say(`Then sign up at http://localhost:${APP_PORT}/sign-up and run this again.`);
      say("(An account made before the app moved to Postgres is in the old embedded database, not in this one.)");
    } else if (!email) {
      say("Which account? Run this again with one of these emails:");
      for (const e of emails) say(`  ${e}`);
    } else if (!emails.includes(email)) {
      say(`No account with the email ${email} in the Postgres database. The accounts in it are:`);
      for (const e of emails) say(`  ${e}`);
      say("(An account made before the app moved to Postgres is in the old embedded database, not in this one.)");
    } else {
      const r = tsx(["packages/db/src/cli.ts", "set-role", email, "admin"], { DATABASE_URL: url("postgres", sec.pg) });
      process.stdout.write(r.stdout + r.stderr);
      code = r.status ?? 1;
      if (code === 0) say(`Open http://localhost:${APP_PORT}/admin and set up two-step verification when it asks.`);
    }
  } finally {
    await stop();
  }
  process.exit(code);
}

/** KEY=value lines of apps/web/.env.local, for scripts that need the app's own settings. A comment after a value is dropped. */
function envFileValues() {
  const out = {};
  for (const line of readEnvFile().split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const v = m[2].trim();
    out[m[1]] = /^(["']).*\1$/.test(v) ? v.slice(1, -1) : v.replace(/\s+#.*$/, "");
  }
  return out;
}

const monthStart = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
};

/**
 * The month's Foodinfo allowance belongs to the API key, not to a database. What the embedded dev
 * database already counted this month is added to this one's counters, once (a marker row says so).
 */
async function carryFoodinfoBudget(pg) {
  const month = monthStart();
  const marker = "foodinfo:carried";
  const done = await withClient(pg, async (c) => (await c.query("SELECT 1 FROM rate_limits WHERE key = $1 AND window_start = $2", [marker, month])).rowCount);
  if (done) return;
  let used = { lookups: 0, requests: 0 };
  if (fs.existsSync(PGLITE_DIR)) {
    const r = tsx(["scripts/dev/foodinfo-used.ts"], { DATABASE_DIR: PGLITE_DIR, DATABASE_URL: "" });
    note(`foodinfo-used exit ${r.status}: ${(r.stdout + r.stderr).trim().slice(-300)}`);
    try {
      used = JSON.parse(r.stdout.trim().split("\n").pop());
    } catch {
      throw new Error(
        "Could not read what the embedded dev database (apps/web/.data/dev) already spent with Foodinfo this month.\n" +
          "Nothing was imported, so the month's allowance can't be overrun. If an app or script is still using that folder, stop it and run this again.",
      );
    }
  }
  await withClient(pg, async (c) => {
    await c.query("BEGIN");
    for (const kind of ["lookups", "requests"]) {
      if (!(used[kind] > 0)) continue;
      await c.query(
        `INSERT INTO rate_limits (key, window_start, count) VALUES ($1, $2, $3)
         ON CONFLICT (key) DO UPDATE SET count = CASE WHEN rate_limits.window_start = EXCLUDED.window_start THEN rate_limits.count + EXCLUDED.count ELSE EXCLUDED.count END,
                                         window_start = EXCLUDED.window_start`,
        [`foodinfo:${kind}`, month, used[kind]],
      );
    }
    await c.query("INSERT INTO rate_limits (key, window_start, count) VALUES ($1, $2, 1) ON CONFLICT (key) DO UPDATE SET window_start = EXCLUDED.window_start, count = 1", [marker, month]);
    await c.query("COMMIT");
  });
  say(`  The embedded dev database had already spent ${used.lookups} lookups and ${used.requests} requests this month: counted here too.`);
}

/** The app's Foodinfo settings from apps/web/.env.local, for the import script. Stops when they aren't there. */
function foodinfoEnv() {
  const foodinfo = Object.fromEntries(Object.entries(envFileValues()).filter(([k]) => k.startsWith("FOODINFO_")));
  if (!foodinfo.FOODINFO_API_KEY || !foodinfo.FOODINFO_ENCRYPTION_KEY || foodinfo.FOODINFO_LICENSED !== "1") {
    fail("apps/web/.env.local doesn't hold the Foodinfo settings (FOODINFO_API_KEY, FOODINFO_ENCRYPTION_KEY and FOODINFO_LICENSED=1).");
  }
  return foodinfo;
}

/** After an import: the nightly job, so new products get neighbours, and the list of live products for whoever grades options. */
async function neighboursAndList(pg, sec, n) {
  step(n, "Product neighbours");
  ensurePython();
  const nightly = py(["-m", "nutrirec.jobs.nightly"], { DATABASE_URL_JOBS: url("nutrilens_rec_jobs", sec.jobs), MODEL_DIR });
  if (nightly.status !== 0) throw new Error(`The nightly job failed:\n${nightly.stdout}${nightly.stderr}`);
  say(`  ${nightly.stdout.trim().split("\n").pop()}`);

  step(n + 1, "List of live products");
  const live = await withClient(pg, async (c) =>
    (
      await c.query(
        `SELECT p.id, p.source, p.barcode, p.made_in, v.category_id AS category, v.kind, v.brand, v.name, v.pack_size AS pack, p.created_at AS added
           FROM products p JOIN product_versions v ON v.id = p.current_version_id
          WHERE p.merged_into_id IS NULL AND p.status IN ('verified','unverified')
          ORDER BY v.category_id, v.brand, v.name, p.id`,
      )
    ).rows,
  );
  fs.writeFileSync(path.join(STATE, "catalogue-live.json"), JSON.stringify(live));
  say(`  ${live.length} products listed in apps/web/.data/rec-dev/catalogue-live.json.`);
}

/**
 * Adds one page (100 products) of Foodinfo's own list: one request, no lookups, as the app's daily
 * sync does. Only products Foodinfo says were made in `country` are added ("all" lifts that);
 * products already in the catalogue are brought up to date as usual.
 */
async function foodinfoPage(sec, args) {
  logToFile("last-import.log");
  const page = /^\d{1,4}$/.test(args[0] ?? "") && Number(args[0]) > 0 ? Number(args[0]) : undefined;
  const country = (args[1] ?? "Nigeria").trim();
  if (!/^[\p{L} .'-]{2,60}$/u.test(country)) fail("The country can only hold letters and spaces. Use `all` to add every product on the page.");
  const foodinfo = foodinfoEnv();

  step(1, "Postgres");
  const { pg, owned, stop } = await startPostgres(sec);
  let code = 0;
  try {
    say(`  ${owned ? "Running" : "Already running"} on 127.0.0.1:${PG_PORT}.`);
    const count = () => withClient(pg, async (c) => Number((await c.query("SELECT count(*) AS n FROM products")).rows[0].n));
    const before = await count().catch(() => 0);
    if (!before) throw new Error("The Postgres database has no catalogue yet. Run 1-start-everything.cmd first and wait for \"Ready\".");

    step(2, "Foodinfo allowance");
    await carryFoodinfoBudget(pg);
    say("  One page costs one request and no product lookups.");

    step(3, `Foodinfo's list, ${page ? `page ${page}` : "the next page in turn"}${/^all$/i.test(country) ? "" : `, made in ${country} only`}`);
    const r = tsx(["scripts/ops/import-foodinfo.ts", "--sync", ...(page ? ["--page", String(page)] : [])], {
      ...foodinfo,
      FOODINFO_MADE_IN: /^all$/i.test(country) ? "" : country,
      DATABASE_URL: url("postgres", sec.pg),
    });
    const lines = (r.stdout + r.stderr).trim().split(/\r?\n/).filter((l) => l && !/TERMINATION NOTICE/.test(l));
    for (const l of lines) say(`  ${l.trim().slice(0, 400)}`);
    if (r.status !== 0) throw new Error("Foodinfo's page could not be read. Nothing was added.");
    say(`  ${(await count()) - before} products added. ${await count()} products in Postgres now.`);

    await neighboursAndList(pg, sec, 4);
    say("\nDone. The app shows the new products straight away; they are unverified until staff check them.");
  } catch (e) {
    code = 1;
    console.error(`\nStopped: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await stop();
  }
  process.exit(code);
}

/**
 * The recommendation audit with the service ordering the options (scripts/ops/recommendation-audit.ts
 * --ranker ml): every option must be one the rules engine allows, and one from another category must
 * be a neighbour above the floor. Needs the service the start window runs.
 */
async function auditMl(sec) {
  logToFile("last-audit.log");
  const env = envFileValues();
  if (!env.RECOMMENDER_URL || !env.RECOMMENDER_SECRET) fail("apps/web/.env.local has no recommender settings. Run 1-start-everything.cmd first and leave its window open.");
  const base = env.RECOMMENDER_URL.replace(/\/+$/, "");
  const version = await fetch(`${base}/version`, { headers: { authorization: `Bearer ${env.RECOMMENDER_SECRET}` }, signal: AbortSignal.timeout(5000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!version) fail(`The recommender service isn't answering at ${base}. Run 1-start-everything.cmd, leave its window open, and run this again.`);
  step(1, "Service");
  say(`  Answering at ${base} (ranker: ${version.ranker ?? "?"}, substitutes: ${version.substitutes ?? "none"}).`);
  step(2, "Audit of every live product, for the 13 profiles");
  const r = tsx(["../../scripts/ops/recommendation-audit.ts", "--ranker", "ml"], env, WEB);
  const out = (r.stdout + r.stderr).split(/\r?\n/).filter((l) => !/TERMINATION NOTICE/.test(l)).join("\n").trim();
  console.log(out.split("\n").map((l) => `  ${l}`).join("\n"));
  const problems = /Problems: (\d+)/.exec(out)?.[1];
  note(`audit exit ${r.status}; problems ${problems ?? "?"}`);
  if (r.status === 0 && problems === "0") say("\nPassed: every option the model ordered is one the rules allow.");
  else console.error(`\nNOT passed (exit ${r.status}, problems: ${problems ?? "unknown"}). Read the lines above. To be safe meanwhile: npm run rec:dev -- off`);
  process.exit(r.status === 0 && problems === "0" ? 0 : 1);
}

/**
 * Exports the staff judgments, trains a ranker on them and promotes it when it meets the release
 * rule (it must beat the rule sort on products it has not seen). A ranker that doesn't stays a
 * candidate and the service keeps ordering by the rule score.
 */
async function trainRanker(sec) {
  logToFile("last-train.log");
  step(1, "Postgres");
  const { pg, owned, stop } = await startPostgres(sec);
  let code = 0;
  try {
    say(`  ${owned ? "Running" : "Already running"} on 127.0.0.1:${PG_PORT}.`);
    const judged = await withClient(pg, async (c) => Number((await c.query("SELECT count(*) AS n FROM rec_judgments")).rows[0].n)).catch(() => -1);
    if (judged < 0) throw new Error("The Postgres database isn't set up yet. Run 1-start-everything.cmd first and wait for \"Ready\".");
    if (!judged) throw new Error("There are no judgments yet. Grade options at /admin/judgments first.");

    step(2, "Judgments export");
    const out = path.join(SERVICE, "data", "exports", new Date().toISOString().slice(0, 10));
    // With the app's own settings (the block in .env.local), so the options are worked out the way the judgments page did.
    const exp = tsx(["-C", "react-server", "../../scripts/ops/export-training.ts", "--judgments", "--out", out], { ...envFileValues(), DATABASE_URL: url("postgres", sec.pg) }, WEB);
    note(`export exit ${exp.status}: ${(exp.stdout + exp.stderr).trim().slice(-600)}`);
    if (exp.status !== 0) throw new Error(`The export failed:\n${exp.stdout}${exp.stderr}`);
    for (const l of exp.stdout.trim().split(/\r?\n/)) say(`  ${l.slice(0, 300)}`);
    const file = path.join(out, "judgments.jsonl");
    if (!fs.existsSync(file) || !fs.statSync(file).size) throw new Error("The export wrote no judgments: none of the graded pairs is an option the rules allow any more.");

    step(3, "Training");
    ensurePython();
    const jobsEnv = { DATABASE_URL_JOBS: url("nutrilens_rec_jobs", sec.jobs), MODEL_DIR };
    const train = py(["-m", "nutrirec.jobs.train_ranker", file], jobsEnv);
    note(`train exit ${train.status}: ${train.stderr.trim().slice(-1500)}`);
    if (train.status !== 0) throw new Error(`Training failed:\n${train.stdout}${train.stderr}`);
    for (const l of train.stdout.trim().split(/\r?\n/)) say(`  ${l}`);
    const version = /^(ranker-[0-9.]+):/m.exec(train.stdout)?.[1];
    if (!version) throw new Error("Training finished but didn't name the version it wrote.");
    say(`  Files: services/recommender/artifacts/${version} (metrics.json, model_card.json).`);

    step(4, "Release rule");
    if (/Release rule MET/.test(train.stdout)) {
      const promote = py(["-m", "nutrirec.jobs.promote", version], jobsEnv);
      if (promote.status !== 0) throw new Error(`Promote refused:\n${promote.stdout}${promote.stderr}`);
      say(`  ${version} beats the rule sort on products it has not seen, and is now the live ranker.`);
      say("  The service reads its model when it starts: close the start window (Ctrl+C) and run 1-start-everything.cmd again.");
    } else {
      say(`  ${version} does not beat the rule sort clearly enough, so it stays a candidate and nothing changes for users.`);
      say("  The service keeps ordering by the rule score. More judgments, or more like-for-like products, are what would change this.");
    }
  } catch (e) {
    code = 1;
    console.error(`\nStopped: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await stop();
  }
  process.exit(code);
}

/**
 * Adds well-known Nigerian products from Foodinfo to the Postgres database (scripts/ops/import-foodinfo.ts,
 * one search per line of data/popular-nigeria-foodinfo.txt), never past the month's lookups, then
 * refreshes the product neighbours and writes the list of live products for whoever grades options.
 */
async function importPopular(sec, args) {
  logToFile("last-import.log");
  const file = path.resolve(ROOT, args[0] ?? path.join("data", "popular-nigeria-foodinfo.txt"));
  let wanted;
  try {
    wanted = fs
      .readFileSync(file, "utf8")
      .split(/\r?\n/)
      .map((l) => l.replace(/#.*$/, "").trim())
      .filter(Boolean)
      .map((l) => {
        const [term, n] = l.split("|").map((x) => x.trim());
        return { term, max: Math.max(1, Math.min(Number(n) || 2, 20)) };
      })
      .filter((w) => /^[\p{L}\p{N}][\p{L}\p{N} .&'-]{1,60}$/u.test(w.term));
  } catch {
    fail(`Could not read the list of products to ask for: ${file}`);
  }
  if (!wanted.length) fail(`${file} names nothing to search for.`);
  const foodinfo = foodinfoEnv();
  const monthly = /^\d+$/.test(foodinfo.FOODINFO_MONTHLY_LOOKUPS ?? "") ? Number(foodinfo.FOODINFO_MONTHLY_LOOKUPS) : 100;

  step(1, "Postgres");
  const { pg, owned, stop } = await startPostgres(sec);
  let code = 0;
  try {
    say(`  ${owned ? "Running" : "Already running"} on 127.0.0.1:${PG_PORT}.`);
    const adminUrl = url("postgres", sec.pg);
    const count = (where = "") => withClient(pg, async (c) => Number((await c.query(`SELECT count(*) AS n FROM products ${where}`)).rows[0].n));
    const before = await count().catch(() => 0);
    if (!before) throw new Error("The Postgres database has no catalogue yet. Run 1-start-everything.cmd first and wait for \"Ready\".");

    step(2, "Foodinfo allowance");
    await carryFoodinfoBudget(pg);
    const left = () =>
      withClient(pg, async (c) => monthly - Number((await c.query("SELECT count FROM rate_limits WHERE key = 'foodinfo:lookups' AND window_start = $1", [monthStart()])).rows[0]?.count ?? 0));
    say(`  ${Math.max(0, await left())} of ${monthly} product lookups left this month.`);

    step(3, "Products from Foodinfo");
    const scriptEnv = { ...foodinfo, DATABASE_URL: adminUrl };
    let added = 0;
    for (const w of wanted) {
      const room = await left();
      if (room <= 0) {
        say("  This month's lookups are used up: stopping here. The rest of the list waits for next month.");
        break;
      }
      const r = tsx(["scripts/ops/import-foodinfo.ts", "--search", w.term, "--max", String(Math.min(w.max, room))], scriptEnv);
      const lines = (r.stdout + r.stderr).trim().split(/\r?\n/).filter((l) => l && !/^Budget left/.test(l) && !/TERMINATION NOTICE/.test(l));
      added += lines.filter((l) => /: added\b/.test(l)).length;
      say(`  ${w.term}: ${lines.map((l) => l.trim().slice(0, 160)).join(" | ") || `no answer (exit ${r.status})`}`);
      if (/Foodinfo is off|budget used up|Still rate-limited/.test(r.stdout + r.stderr)) break;
    }
    const after = await count();
    say(`  ${added} products added. ${after} products in Postgres now, ${await count("WHERE merged_into_id IS NULL AND status IN ('verified','unverified')")} live. ${Math.max(0, await left())} lookups left this month.`);

    await neighboursAndList(pg, sec, 4);
    say("\nDone. The app shows the new products straight away; they are unverified until staff check them.");
  } catch (e) {
    code = 1;
    console.error(`\nStopped: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await stop();
  }
  process.exit(code);
}

async function setup(sec) {
  step(1, "Postgres");
  const { pg, owned, stop } = await startPostgres(sec);
  try {
    say(`  ${owned ? "Running" : "Already running from an earlier run"} on 127.0.0.1:${PG_PORT} (data: apps/web/.data/rec-dev/pg).`);
    note(`app port ${APP_PORT} open: ${await portOpen(APP_PORT)}; service port ${SERVICE_PORT} open: ${await portOpen(SERVICE_PORT)}; embedded db folder: ${fs.existsSync(PGLITE_DIR)}; python: ${fs.existsSync(venvPython())}`);

    step(2, "Migrations");
    const adminUrl = url("postgres", sec.pg);
    const mig = tsx(["packages/db/src/cli.ts", "migrate"], { DATABASE_URL: adminUrl });
    note(`migrate exit ${mig.status} signal ${mig.signal} error ${mig.error?.message ?? "-"}`);
    if (mig.status !== 0) throw new Error(`Migrations failed:\n${mig.stdout}${mig.stderr}${mig.error ? `\n${mig.error.message}` : ""}`);
    say(`  ${mig.stdout.trim().split("\n").pop().slice(0, 200)}`);

    step(3, "Catalogue");
    let products = await withClient(pg, async (c) => Number((await c.query("SELECT count(*) AS n FROM products")).rows[0].n));
    if (!products) {
      if (!fs.existsSync(PGLITE_DIR)) throw new Error("There is no embedded dev database to copy from (apps/web/.data/dev). Import products first (README: Adding products).");
      await stopRunningApp("The first catalogue copy needs the old database to itself.");
      say("  Copying the catalogue from the embedded dev database …");
      const copy = tsx(["scripts/ops/copy-catalogue.ts", "--apply"], { SOURCE_DATABASE_DIR: PGLITE_DIR, TARGET_DATABASE_URL: adminUrl });
      note(`copy-catalogue exit ${copy.status} signal ${copy.signal} error ${copy.error?.message ?? "-"}`);
      if (copy.status !== 0) throw new Error(`The catalogue copy failed:\n${copy.stdout}${copy.stderr}${copy.error ? `\n${copy.error.message}` : ""}`);
      note(copy.stdout.trim().split("\n").slice(-12).join(" / "));
      products = await withClient(pg, async (c) => Number((await c.query("SELECT count(*) AS n FROM products")).rows[0].n));
    }
    const live = await withClient(pg, async (c) => Number((await c.query("SELECT count(*) AS n FROM products WHERE merged_into_id IS NULL AND status IN ('verified','unverified')")).rows[0].n));
    say(`  ${products} products in Postgres, ${live} live.`);
    if (!live) throw new Error("No live products: there is nothing to build neighbours from.");

    step(4, "Database roles for the Python side");
    await withClient(pg, async (c) => {
      // Passwords are hex made by this script: safe to place in the statement (ALTER ROLE takes no parameters).
      await c.query(`ALTER ROLE nutrilens_rec_ro LOGIN PASSWORD '${sec.ro}'`);
      await c.query(`ALTER ROLE nutrilens_rec_jobs LOGIN PASSWORD '${sec.jobs}'`);
    });
    say("  nutrilens_rec_ro (service) and nutrilens_rec_jobs (jobs) can sign in.");

    step(5, "Python environment");
    ensurePython();

    step(6, "Substitutes model");
    const jobsEnv = { DATABASE_URL_JOBS: url("nutrilens_rec_jobs", sec.jobs), MODEL_DIR };
    const liveModel = async () => withClient(pg, async (c) => (await c.query("SELECT version FROM rec_models WHERE kind = 'substitutes' AND status = 'live'")).rows[0]?.version ?? null);
    let version = await liveModel();
    if (version && !fs.existsSync(path.join(MODEL_DIR, version))) {
      say(`  ${version} is live but its files are missing from services/recommender/artifacts: training again.`);
      version = null;
    }
    if (!version) {
      say("  Training the baseline (TF-IDF on names plus nutrients, from the catalogue alone) …");
      const train = py(["-m", "nutrirec.jobs.train_substitutes", "--baseline-only"], jobsEnv);
      if (train.status !== 0) throw new Error(`Training failed:\n${train.stdout}${train.stderr}`);
      say(train.stdout.trim().split("\n").map((l) => `  ${l}`).join("\n"));
      const made = /^(substitutes-[0-9.]+):/m.exec(train.stdout)?.[1];
      if (!made) throw new Error("Training finished but didn't name the version it wrote.");
      const promote = py(["-m", "nutrirec.jobs.promote", made], jobsEnv);
      if (promote.status !== 0) throw new Error(`Promote failed:\n${promote.stdout}${promote.stderr}`);
      version = made;
    }
    say(`  Live: ${version}.`);

    step(7, "Nightly job (product neighbours)");
    const nightly = py(["-m", "nutrirec.jobs.nightly"], jobsEnv);
    if (nightly.status !== 0) throw new Error(`The nightly job failed:\n${nightly.stdout}${nightly.stderr}`);
    say(`  ${nightly.stdout.trim().split("\n").pop()}`);

    step(8, "App settings");
    const env = writeEnvBlock(sec);
    if (env === "written") say("  apps/web/.env.local now points the app at this Postgres, with RECOMMENDER=ml.");
    if (env === "unchanged") say("  apps/web/.env.local already points the app at this Postgres.");
    const accounts = await withClient(pg, async (c) => Number((await c.query("SELECT count(*) AS n FROM users")).rows[0].n));
    return { stop, env, accounts };
  } catch (e) {
    await stop();
    fail(e instanceof Error ? e.message : String(e));
  }
}

/** Starts the service, or uses this project's own service when an earlier run left it up. */
async function startService(sec) {
  const base = `http://127.0.0.1:${SERVICE_PORT}`;
  const version = () => fetch(`${base}/version`, { headers: { authorization: `Bearer ${sec.recommender}` } }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (await portOpen(SERVICE_PORT)) {
    const v = await version();
    if (!v) fail(`Port ${SERVICE_PORT} is in use by something that isn't this project's recommender service. Stop it, or set REC_SERVICE_PORT.`);
    return { child: null, version: v };
  }
  const child = spawn(venvPython(), ["-m", "uvicorn", "nutrirec.api.main:app", "--host", "127.0.0.1", "--port", String(SERVICE_PORT), "--no-access-log"], {
    cwd: SERVICE,
    env: { ...process.env, RECOMMENDER_SECRET: sec.recommender, DATABASE_URL_RO: url("nutrilens_rec_ro", sec.ro), MODEL_DIR },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => process.stdout.write(d));
  child.stderr.on("data", (d) => process.stderr.write(d));
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) fail("The service stopped while starting. Read the lines above.");
    const ok = await fetch(`${base}/health`).then((r) => r.ok).catch(() => false);
    if (ok) return { child, version: await version() };
    await sleep(500);
  }
  child.kill();
  fail("The service did not answer on /health within 30 seconds.");
}

/** `npm run dev` in this window. Returns a function that stops it and everything it started. */
function startApp() {
  const app = spawn("npm", ["run", "dev"], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], shell: WIN, detached: !WIN });
  app.stdout.on("data", (d) => process.stdout.write(d));
  app.stderr.on("data", (d) => process.stderr.write(d));
  const kill = () => {
    if (app.exitCode !== null || app.pid === undefined) return;
    try {
      if (WIN) spawnSync("taskkill", ["/pid", String(app.pid), "/T", "/F"], { stdio: "ignore" });
      else process.kill(-app.pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  };
  return { app, kill };
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "off") return off();
  const sec = secrets();
  if (args[0] === "admin") return makeAdmin(sec, args[1]);
  if (args[0] === "import-popular") return importPopular(sec, args.slice(1));
  if (args[0] === "foodinfo-page") return foodinfoPage(sec, args.slice(1));
  if (args[0] === "train-ranker") return trainRanker(sec);
  if (args[0] === "audit") return auditMl(sec);

  const withApp = args.includes("--app");
  logToFile();
  process.on("exit", (code) => note(`ended with exit code ${code}`));
  process.on("uncaughtException", (e) => {
    console.error(`\nStopped unexpectedly: ${e?.stack ?? e}`);
    process.exit(1);
  });
  await takeOver();
  takeLock();
  const { stop, env, accounts } = await setup(sec);

  step(9, "Recommender service");
  const { child, version } = await startService(sec);
  say(`  ${child ? "Answering" : "Already running from an earlier run"} on http://127.0.0.1:${SERVICE_PORT} (ranker: ${version?.ranker ?? "?"}, substitutes: ${version?.substitutes ?? "none"}).`);
  if (version?.ranker === "stub-0") say("  No trained ranker yet: the service orders by the rule score until one is promoted (needs staff judgments).");

  let killApp = () => {};
  let closing = false;
  const close = async (code = 0) => {
    if (closing) return;
    closing = true;
    killApp();
    child?.kill();
    await stop();
    process.exit(code);
  };
  if (args.includes("--setup-only")) {
    say("\nSet-up finished and checked. Stopping (--setup-only).");
    return close(0);
  }
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.on(signal, () => void close(0));
  child?.on("exit", (code) => {
    if (!closing) {
      console.error(`\nThe service stopped (exit ${code}). The app falls back to the rule sort until this is started again.`);
      void close(1);
    }
  });

  const onPostgres = env !== "blocked";
  const next = () => {
    if (!onPostgres) return;
    if (!accounts) {
      say("Next:");
      say(`  1. Sign up at http://localhost:${APP_PORT}/sign-up. The app now uses a new database, so an account made earlier isn't in it.`);
      say("  2. Run 2-make-admin.cmd (or: npm run rec:dev -- admin <your email>), then set up two-step verification when /admin asks.");
    }
    say("To go back to the old database and its accounts: npm run rec:dev -- off");
  };

  if (!withApp) {
    say("\nReady. Leave this window open: it runs Postgres and the service. Ctrl+C stops both.");
    say("Start the app in a second terminal: npm run dev   (restart it if it was already running)");
    next();
    return;
  }

  step(10, "The app");
  // Whatever copy of the app is running was started elsewhere, perhaps before the settings changed:
  // this window runs the one that is known to use them.
  await stopRunningApp("This window runs the app itself, with the current settings.").catch((e) => fail(e.message));
  const started = startApp();
  killApp = started.kill;
  started.app.on("exit", (code) => {
    if (!closing) {
      console.error(`\nThe app stopped (exit ${code}).`);
      void close(code ?? 1);
    }
  });
  for (let i = 0; i < 120 && !(await portOpen(APP_PORT)); i++) await sleep(1000);
  say(`\nReady. The app is at http://localhost:${APP_PORT}. Leave this window open: it runs Postgres, the service and the app. Ctrl+C stops all three.`);
  next();
}

main().catch((e) => fail(e instanceof Error ? e.stack ?? e.message : String(e)));
