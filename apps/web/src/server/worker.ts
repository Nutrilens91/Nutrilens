import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, gte, lt, schema, sql } from "@nutrilens/db";
import { config } from "./config";
import { getDb } from "./db";
import { foodinfoSettings } from "./foodinfo";
import { syncFoodinfoPage } from "./foodinfo-sync";
import { registerDaily, runPending, startJobLoop } from "./jobs";
import { audit } from "./ops";
import { storage } from "./storage";
import { deleteExpiredPhotos } from "./submissions"; // also registers the label-reading job
import { runNightlyReassess } from "./reassess"; // also registers the reassess.batch job (H15)

/**
 * Background work. Runs inside the web server by default (JOBS_INLINE); the queue lives in
 * Postgres, so it can move to a separate worker process later without changes.
 */

const csv = (v: unknown) => {
  const s = v === null || v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v);
  const safe = /^[=+\-@\t]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** Nightly copy of yesterday's audit log to storage (S6), so a database restore can't erase history. */
export async function exportAuditDay(day: string): Promise<string | null> {
  const start = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(start.getTime())) return null;
  const end = new Date(start.getTime() + 86_400_000);
  const db = await getDb();
  const rows = await db
    .select()
    .from(schema.auditLog)
    .where(and(gte(schema.auditLog.createdAt, start), lt(schema.auditLog.createdAt, end)))
    .orderBy(asc(schema.auditLog.id));
  const lines = ["id,created_at,actor_id,action,target,metadata", ...rows.map((r) => [r.id, r.createdAt.toISOString(), r.actorId, r.action, r.target, r.metadata].map(csv).join(","))];
  const key = `audit/${randomUUID()}.csv`;
  await storage().put(key, Buffer.from(lines.join("\r\n") + "\r\n"), "text/csv");
  await audit("audit.exported", { target: `storage:${key}`, metadata: { day, rows: rows.length } });
  return key;
}

registerDaily("daily.photo_retention", async () => {
  await deleteExpiredPhotos();
});
registerDaily("daily.audit_export", async (payload) => {
  const day = typeof payload.day === "string" ? payload.day : new Date().toISOString().slice(0, 10);
  const yesterday = new Date(new Date(`${day}T00:00:00Z`).getTime() - 86_400_000).toISOString().slice(0, 10);
  await exportAuditDay(yesterday);
});

// Expired tokens and old rate-limit windows hold emails and phone numbers: don't keep them. (40 days:
// the Foodinfo budget is a month-long window in the same table.)
registerDaily("daily.auth_cleanup", async () => {
  const db = await getDb();
  await db.execute(sql`DELETE FROM auth_tokens WHERE expires_at < now() - interval '1 day'`);
  await db.execute(sql`DELETE FROM rate_limits WHERE window_start < now() - interval '40 days'`);
});

// H15: re-check saved and recently eaten products against current rules and data every night.
registerDaily("daily.reassess", async (payload) => {
  await runNightlyReassess(typeof payload.day === "string" ? payload.day : new Date().toISOString().slice(0, 10));
});

// One page of Foodinfo's list (100 products) a day: new products added, ours brought in line
// with theirs (foodinfo-sync.ts). Off unless Foodinfo is set up and licensed.
registerDaily("daily.foodinfo_sync", async () => {
  const s = foodinfoSettings();
  // LIBRARY_ONLY: products join through review, not from Foodinfo's list on a timer.
  if (!s.enabled || !s.dailySync || config.libraryOnly) return;
  const r = await syncFoodinfoPage(await getDb(), s);
  // "busy" (429) and network errors: fail the job so it is tried again with a delay.
  if (r.result === "busy" || r.result === "error") throw new Error(`Foodinfo sync page ${r.page}: ${r.result}`);
  const { result, ...counts } = r;
  await audit("catalogue.foodinfo_sync", { target: "catalogue", metadata: { result, ...counts } });
});

export function startWorker() {
  startJobLoop();
  void runPending();
}
