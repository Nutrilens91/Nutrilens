import "server-only";
import { after } from "next/server";
import { schema, sql } from "@nutrilens/db";
import { config } from "./config";
import { getDb } from "./db";
import { redactErrorMessage } from "./redact";

/**
 * Background jobs in Postgres (no extra service). A job is claimed with FOR UPDATE SKIP LOCKED,
 * so several server instances (or a separate worker) never run the same job twice. Failed jobs
 * retry with backoff, then stop as "failed" for someone to look at.
 */

export type JobHandler = (payload: Record<string, unknown>) => Promise<void>;
const handlers = new Map<string, JobHandler>();
const daily = new Map<string, JobHandler>();

export function registerJob(kind: string, fn: JobHandler) {
  handlers.set(kind, fn);
}
/** Runs once a day (the first tick after midnight UTC). */
export function registerDaily(kind: string, fn: JobHandler) {
  daily.set(kind, fn);
  handlers.set(kind, fn);
}

export async function enqueue(kind: string, payload: Record<string, unknown>, dedupeKey?: string) {
  const db = await getDb();
  await db
    .insert(schema.jobs)
    .values({ kind, payload, dedupeKey: dedupeKey ?? null })
    .onConflictDoNothing();
  if (config.jobsInline) soon(() => void runPending());
}

/**
 * Runs `fn` once the current request has been answered. On a serverless host the process can be
 * frozen as soon as the response is sent, so a bare timer may never fire: `after` keeps the
 * function alive for it. Outside a request (the job loop, scripts, tests) a timer is right.
 */
function soon(fn: () => void) {
  try {
    after(fn);
  } catch {
    setTimeout(fn, 0);
  }
}

type JobRow = { id: number; kind: string; payload: Record<string, unknown>; attempts: number };

async function claim(): Promise<JobRow | null> {
  const db = await getDb();
  // A job whose runner died (lock expired) is picked up again below, but not for ever: after
  // 5 attempts it stops as "failed", like a job that threw.
  await db.execute(sql`
    UPDATE jobs SET status = 'failed', locked_until = NULL, last_error = coalesce(last_error, 'runner stopped before finishing'), updated_at = now()
    WHERE status = 'running' AND locked_until < now() AND attempts >= 5`);
  const res = (await db.execute(sql`
    UPDATE jobs SET status = 'running', attempts = attempts + 1, locked_until = now() + interval '5 minutes', updated_at = now()
    WHERE id = (
      SELECT id FROM jobs
      WHERE (status = 'queued' AND run_after <= now()) OR (status = 'running' AND locked_until < now())
      ORDER BY run_after LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    RETURNING id, kind, payload, attempts`)) as unknown as { rows: JobRow[] };
  return res.rows[0] ?? null;
}

async function finish(id: number, error?: string, attempts = 0) {
  const db = await getDb();
  if (!error) {
    await db.execute(sql`UPDATE jobs SET status = 'done', locked_until = NULL, last_error = NULL, updated_at = now() WHERE id = ${id}`);
  } else if (attempts >= 5) {
    await db.execute(sql`UPDATE jobs SET status = 'failed', locked_until = NULL, last_error = ${error.slice(0, 500)}, updated_at = now() WHERE id = ${id}`);
  } else {
    const delaySec = 30 * 2 ** attempts;
    await db.execute(sql`UPDATE jobs SET status = 'queued', locked_until = NULL, last_error = ${error.slice(0, 500)},
      run_after = now() + make_interval(secs => ${delaySec}), updated_at = now() WHERE id = ${id}`);
  }
}

let running = false;
/** Runs ready jobs until none are left. Safe to call often; only one loop runs per process. */
export async function runPending(max = 50): Promise<number> {
  if (running) return 0;
  running = true;
  let n = 0;
  try {
    for (; n < max; n++) {
      const job = await claim();
      if (!job) break;
      const fn = handlers.get(job.kind);
      try {
        if (!fn) throw new Error(`no handler for ${job.kind}`);
        await fn(job.payload);
        await finish(job.id);
      } catch (e) {
        console.error(JSON.stringify({ level: "error", at: new Date().toISOString(), message: `job ${job.kind} failed: ${redactErrorMessage(e)}` }));
        // Redacted here too: driver messages carry query parameters (X-10).
        await finish(job.id, redactErrorMessage(e), job.attempts);
      }
    }
  } finally {
    running = false;
  }
  return n;
}

async function scheduleDaily() {
  const day = new Date().toISOString().slice(0, 10);
  const db = await getDb();
  for (const kind of daily.keys()) {
    const key = `daily:${kind}:${day}`;
    // Once per day even after the job finished (the unique index only covers queued/running).
    await db.execute(sql`INSERT INTO jobs (kind, payload, dedupe_key)
      SELECT ${kind}, ${JSON.stringify({ day })}::jsonb, ${key}
      WHERE NOT EXISTS (SELECT 1 FROM jobs WHERE dedupe_key = ${key})
      ON CONFLICT DO NOTHING`);
  }
}

/**
 * One pass: queue today's daily jobs if they aren't yet, then run whatever is ready. For hosts
 * with no long-lived process, where a scheduler calls /api/cron/jobs instead of the loop below.
 */
export async function runDue(max = 50): Promise<number> {
  await scheduleDaily();
  return runPending(max);
}

const g = globalThis as unknown as { __nlJobsTimer?: ReturnType<typeof setInterval> };
/** Started from instrumentation when JOBS_INLINE isn't "0". */
export function startJobLoop(intervalMs = 5000) {
  if (g.__nlJobsTimer) return;
  g.__nlJobsTimer = setInterval(() => {
    void scheduleDaily()
      .then(() => runPending())
      .catch(() => {});
  }, intervalMs);
  g.__nlJobsTimer.unref?.();
}
