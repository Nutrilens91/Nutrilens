/**
 * Launch gates (IMPLEMENTATION_PLAN.md §6, "Launch gates", and the P8 readiness items).
 *
 * This module takes a database handle instead of opening one, and imports nothing that needs
 * the Next.js server runtime, so the same code backs the admin page (/admin/launch) and the
 * release CLI (`npm run launch:check`). Keep it that way: no "server-only", no "@/" aliases.
 *
 * Honesty rules:
 * - A gate that needs a person is NOT MET until someone records evidence (a `launch.signoff`
 *   audit entry). Nothing here infers that a human step happened.
 * - Version-bound sign-offs (dietitian, native-speaker check) only count for the rules version
 *   that is live now: publishing new rules invalidates them.
 * - A measured gate with too little data is UNKNOWN, not met.
 */
import { DEFAULT_RULES, upgradeRulesConfig, validateRulesConfig } from "@nutrilens/rules";
import { and, desc, eq, gte, inArray, schema, sql, type Db } from "@nutrilens/db";
import { LEGAL_DOCS } from "../lib/legal";
import { countTrust } from "./catalogue-counts";

export type GateStatus = "met" | "not_met" | "unknown";

export type GateId =
  | "security_findings"
  | "dietitian_rules"
  | "dpia_privacy"
  | "verified_skus"
  | "not_found_rate"
  | "review_turnaround"
  | "legal_review"
  | "ndpc_steps"
  | "restore_drill"
  | "load_test"
  | "allergen_words"
  | "email_verification"
  | "learned_ranking";

export interface GateDef {
  id: GateId;
  title: string;
  target: string;
  /** "measured": computed from the database. "signoff": recorded by an admin with evidence. */
  kind: "measured" | "signoff";
  /** One of the six launch gates named in the plan (the others are P8 readiness items). */
  planGate: boolean;
  /** Sign-off only counts for the rules version it names, and only while that version is live. */
  versionBound?: boolean;
  /** A sign-off older than this no longer counts (repeat the drill / test). */
  maxAgeDays?: number;
  howMeasured: string;
  /** Where the procedure or checklist lives. */
  guide?: string;
}

export const GATES: readonly GateDef[] = [
  {
    id: "security_findings",
    title: "No open critical or high security findings",
    target: "0 open critical/high after the external penetration test and retest",
    kind: "signoff",
    planGate: true,
    howMeasured: "Recorded by an admin from the external firm's final (retest) report. Open findings are tracked in docs/security/findings.md.",
    guide: "docs/security/pentest-scope.md",
  },
  {
    id: "dietitian_rules",
    title: "Dietitian has approved the published rules version",
    target: "Sign-off names the rules version that is live now",
    kind: "signoff",
    planGate: true,
    versionBound: true,
    howMeasured: "Recorded by an admin with the dietitian's name and the rules version they reviewed. Publishing a new rules version invalidates it.",
    guide: "/admin/rules (impact preview)",
  },
  {
    id: "dpia_privacy",
    title: "DPIA complete and privacy policy live",
    target: "DPIA signed off and /privacy no longer marked draft",
    kind: "signoff",
    planGate: true,
    howMeasured: "Sign-off recorded by an admin after the DPO/counsel approves docs/compliance/dpia.md, AND the privacy page's status set to final in src/lib/legal.ts.",
    guide: "docs/compliance/dpia.md",
  },
  {
    id: "verified_skus",
    title: "At least 500 SKUs checked against the pack",
    target: "≥ 500",
    kind: "measured",
    planGate: true,
    howMeasured:
      "Live products (not merged, not demo data) with status verified whose current version was checked against the physical pack: bulk-verified and auto-checked imports don't count (server/catalogue-counts.ts).",
  },
  {
    id: "not_found_rate",
    title: "Beta not-found rate under 35%",
    target: "< 35% over the last 14 days (needs ≥ 100 lookups)",
    kind: "measured",
    planGate: true,
    howMeasured: "lookup_stats over the last 14 days (UTC): not found ÷ (found + via Open Food Facts + not found). Mistyped barcodes are excluded.",
  },
  {
    id: "review_turnaround",
    title: "Median review turnaround under 48 h",
    target: "< 48 h median over the last 30 days",
    kind: "measured",
    planGate: true,
    howMeasured:
      "From the audit log: each submission.confirmed or submission.resubmitted to the next decision (approved, rejected, duplicate or fix requested), for decisions in the last 30 days.",
  },
  {
    id: "legal_review",
    title: "Legal review (FCCPA, ODbL, terms, affiliate disclosure)",
    target: "Counsel sign-off, and /terms and /disclosure no longer marked draft",
    kind: "signoff",
    planGate: false,
    howMeasured: "Sign-off recorded by an admin after counsel's review, AND the terms and disclosure pages set to final in src/lib/legal.ts.",
    guide: "docs/compliance/ndpc-checklist.md",
  },
  {
    id: "ndpc_steps",
    title: "NDPC steps (registration / filing, DPO, breach process)",
    target: "Every item in the NDPC checklist done or marked not applicable by counsel",
    kind: "signoff",
    planGate: false,
    howMeasured: "Sign-off recorded by an admin against docs/compliance/ndpc-checklist.md.",
    guide: "docs/compliance/ndpc-checklist.md",
  },
  {
    id: "restore_drill",
    title: "Backup restore drill passed",
    target: "Drill passed in the last 90 days",
    kind: "signoff",
    planGate: false,
    maxAgeDays: 90,
    howMeasured: "Sign-off recorded from the checklist in docs/runbooks/restore-drill.md (row counts match, health data decrypts).",
    guide: "docs/runbooks/restore-drill.md",
  },
  {
    id: "load_test",
    title: "Load test passed on staging",
    target: "All k6 thresholds green in the last 60 days",
    kind: "signoff",
    planGate: false,
    maxAgeDays: 60,
    howMeasured: "Sign-off recorded from a k6 run against staging (scripts/load/README.md), with the summary attached as evidence.",
    guide: "scripts/load/README.md",
  },
  {
    id: "allergen_words",
    title: "Native-speaker check of local allergen words",
    target: "Sign-off names the rules version that is live now",
    kind: "signoff",
    planGate: false,
    versionBound: true,
    howMeasured: "Recorded by an admin with the reviewer(s) name and the rules version whose lexicons they checked (Yoruba, Hausa, Igbo, Pidgin words).",
    guide: "/admin/rules",
  },
  {
    id: "email_verification",
    title: "Email verification on",
    target: "New accounts confirm their email (RESEND_API_KEY set, or SIMPLE_AUTH=0)",
    kind: "measured",
    planGate: false,
    howMeasured: "Read from the server's configuration: met when sign-up is confirm-by-email (config.simpleAuth is false), which RESEND_API_KEY switches on.",
  },
  {
    id: "learned_ranking",
    title: "Learned ordering of options checked (only when it is on)",
    target: "RECOMMENDER is rules, or the sign-off names the ranking model that is live now",
    kind: "signoff",
    planGate: false,
    howMeasured:
      "Met while RECOMMENDER is rules (options are ordered by the published rules alone). With ml or ab: recorded by an admin once the recommendation audit is clean with --ranker ml, the model card is filed and the DPIA covers the recommendation events; the evidence must name the live ranking model version, so promoting a new model needs a new sign-off.",
    guide: "docs/recommender.md",
  },
];

/** The recommender mode as config.ts reads it. */
export const recommenderFromEnv = (env: Record<string, string | undefined> = process.env): "rules" | "ml" | "ab" => {
  const v = (env.RECOMMENDER ?? "").trim().toLowerCase();
  return v === "ml" || v === "ab" ? v : "rules";
};

/** Direct sign-up without email confirmation, as config.ts reads it: forced by SIMPLE_AUTH=1, or no RESEND_API_KEY and no SIMPLE_AUTH=0. */
export const simpleAuthFromEnv = (env: Record<string, string | undefined> = process.env) => env.SIMPLE_AUTH === "1" || (env.SIMPLE_AUTH !== "0" && !env.RESEND_API_KEY);

export const EMAIL_VERIFICATION_OFF =
  "Direct sign-up creates accounts without confirming the email. Set RESEND_API_KEY and EMAIL_FROM (and remove SIMPLE_AUTH=1 if set) to switch to confirm-by-email.";

export const GATE_IDS = GATES.map((g) => g.id);
export const gateDef = (id: string) => GATES.find((g) => g.id === id);

export const SKU_TARGET = 500;
export const NOT_FOUND_MAX = 0.35;
export const NOT_FOUND_MIN_LOOKUPS = 100;
export const TURNAROUND_MAX_HOURS = 48;

// ---------------------------------------------------------------- sign-offs

export const SIGNOFF_ACTION = "launch.signoff";

export interface Signoff {
  gate: GateId;
  outcome: "met" | "not_met";
  /** Rules version, for version-bound gates. */
  version: string | null;
  signedBy: string;
  /** YYYY-MM-DD: when the person signed (may be earlier than when it was recorded). */
  date: string;
  note: string;
  evidence: string;
  recordedAt: Date;
  recordedBy: string | null;
}

const clean = (v: unknown, max: number) =>
  typeof v === "string"
    ? v
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
        .trim()
        .slice(0, max)
    : "";

/**
 * Validates the sign-off form. `knownVersions` are the rules versions that exist (published,
 * draft, or built in), so a dietitian can approve a draft before it is published.
 */
export function parseSignoff(
  fields: Record<string, unknown>,
  ctx: { knownVersions: ReadonlySet<string>; today: string },
): { ok: true; value: Omit<Signoff, "recordedAt" | "recordedBy"> } | { ok: false; error: string } {
  const def = gateDef(clean(fields.gate, 40));
  if (!def || def.kind !== "signoff") return { ok: false, error: "Choose a gate that is signed off by a person." };
  const outcome = fields.outcome === "met" ? "met" : fields.outcome === "not_met" ? "not_met" : null;
  if (!outcome) return { ok: false, error: "Choose whether the gate is met." };
  const signedBy = clean(fields.signedBy, 100);
  if (signedBy.length < 2) return { ok: false, error: "Enter the name of the person who signed off." };
  const date = clean(fields.date, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) return { ok: false, error: "Enter the sign-off date as YYYY-MM-DD." };
  if (date > ctx.today || date < "2026-01-01") return { ok: false, error: "The sign-off date can't be in the future or before 2026." };
  const evidence = clean(fields.evidence, 300);
  if (outcome === "met" && evidence.length < 3) return { ok: false, error: "Say where the evidence is (report file, ticket or link)." };
  const note = clean(fields.note, 1000);
  let version: string | null = null;
  if (def.versionBound) {
    version = clean(fields.version, 40);
    if (!ctx.knownVersions.has(version)) return { ok: false, error: "Enter a rules version that exists (see /admin/rules)." };
  }
  return { ok: true, value: { gate: def.id, outcome, version, signedBy, date, note, evidence } };
}

/** Newest sign-off per gate from `launch.signoff` audit entries (newest first in `rows`). */
export function latestSignoffs(rows: { actorId: string | null; metadata: Record<string, unknown> | null; createdAt: Date }[]): Map<GateId, Signoff> {
  const out = new Map<GateId, Signoff>();
  for (const r of rows) {
    const m = r.metadata ?? {};
    const def = gateDef(String(m.gate ?? ""));
    if (!def || out.has(def.id)) continue;
    out.set(def.id, {
      gate: def.id,
      outcome: m.outcome === "met" ? "met" : "not_met",
      version: typeof m.version === "string" ? m.version : null,
      signedBy: String(m.signedBy ?? ""),
      date: String(m.date ?? ""),
      note: String(m.note ?? ""),
      evidence: String(m.evidence ?? ""),
      recordedAt: r.createdAt,
      recordedBy: r.actorId,
    });
  }
  return out;
}

// ---------------------------------------------------------------- measurements (pure)

export function notFoundRate(counts: { hit: number; offHit: number; miss: number }): { rate: number | null; total: number } {
  const total = counts.hit + counts.offHit + counts.miss;
  return { rate: total ? counts.miss / total : null, total };
}

export const REVIEW_STARTS = ["submission.confirmed", "submission.resubmitted"] as const;
export const REVIEW_DECISIONS = ["submission.approved", "submission.rejected", "submission.duplicate", "submission.fix_requested"] as const;
/** Ends a waiting period without a decision (not counted). */
export const REVIEW_CANCELS = ["submission.withdrawn"] as const;

export interface ReviewEvent {
  target: string;
  action: string;
  at: Date;
}

/**
 * Pairs each "sent for review" with the next decision on the same submission. Durations count
 * when the decision falls on or after `since`. Also returns submissions still waiting, and how
 * many of those have waited longer than the target (they don't appear in the median yet, so
 * they are shown beside it).
 */
export function reviewTurnaround(events: ReviewEvent[], since: Date, now: Date): { hours: number[]; medianHours: number | null; waiting: number; waitingOverTarget: number } {
  const byTarget = new Map<string, ReviewEvent[]>();
  for (const e of events) {
    const list = byTarget.get(e.target) ?? [];
    list.push(e);
    byTarget.set(e.target, list);
  }
  const hours: number[] = [];
  let waiting = 0;
  let waitingOverTarget = 0;
  for (const list of byTarget.values()) {
    list.sort((a, b) => a.at.getTime() - b.at.getTime());
    let open: Date | null = null;
    for (const e of list) {
      if ((REVIEW_STARTS as readonly string[]).includes(e.action)) open ??= e.at;
      else if ((REVIEW_DECISIONS as readonly string[]).includes(e.action)) {
        if (open && e.at >= since) hours.push((e.at.getTime() - open.getTime()) / 3_600_000);
        open = null;
      } else if ((REVIEW_CANCELS as readonly string[]).includes(e.action)) open = null;
    }
    if (open) {
      waiting++;
      if ((now.getTime() - open.getTime()) / 3_600_000 > TURNAROUND_MAX_HOURS) waitingOverTarget++;
    }
  }
  return { hours, medianHours: median(hours), waiting, waitingOverTarget };
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

// ---------------------------------------------------------------- evaluation

export interface GateResult extends GateDef {
  status: GateStatus;
  /** The measured or recorded value, in words. */
  value: string;
  evidence: string;
  updatedAt: Date | null;
  signoff: Signoff | null;
}

export interface GateReport {
  generatedAt: Date;
  activeRulesVersion: string;
  gates: GateResult[];
  allMet: boolean;
  planGatesMet: boolean;
}

const rowsOf = <T>(r: unknown): T[] => ((r as { rows?: T[] }).rows ?? (r as T[])) as T[];
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const fmtHours = (h: number) => (h < 1 ? `${Math.round(h * 60)} min` : `${h.toFixed(1)} h`);

/** The rules version new results use: newest valid published version, else the built-in rules (mirrors rules-store.getActiveRules). */
export async function activeRulesVersion(db: Db): Promise<{ active: string; known: Set<string> }> {
  const rows = await db
    .select({ version: schema.rulesVersions.version, status: schema.rulesVersions.status, config: schema.rulesVersions.config, publishedAt: schema.rulesVersions.publishedAt })
    .from(schema.rulesVersions)
    .orderBy(desc(schema.rulesVersions.publishedAt));
  const known = new Set<string>([DEFAULT_RULES.version]);
  for (const r of rows) if (r.status !== "discarded") known.add(r.version);
  const live = rows.find((r) => r.status === "published");
  const active = live && validateRulesConfig(upgradeRulesConfig(live.config), DEFAULT_RULES).ok ? live.version : DEFAULT_RULES.version;
  return { active, known };
}

export async function readSignoffs(db: Db): Promise<Map<GateId, Signoff>> {
  const rows = await db
    .select({ actorId: schema.auditLog.actorId, metadata: schema.auditLog.metadata, createdAt: schema.auditLog.createdAt })
    .from(schema.auditLog)
    .where(eq(schema.auditLog.action, SIGNOFF_ACTION))
    .orderBy(desc(schema.auditLog.id))
    .limit(1000);
  return latestSignoffs(rows);
}

function signoffResult(def: GateDef, s: Signoff | undefined, ctx: { activeVersion: string; now: Date }): Pick<GateResult, "status" | "value" | "evidence" | "updatedAt"> {
  if (!s) return { status: "not_met", value: "No sign-off recorded", evidence: "Needs a person: record evidence on /admin/launch when done.", updatedAt: null };
  const who = `${s.signedBy}, ${s.date}`;
  const ev = [s.evidence, s.note].filter(Boolean).join(" — ");
  if (s.outcome !== "met") return { status: "not_met", value: `Recorded as not met (${who})`, evidence: ev || "No details.", updatedAt: s.recordedAt };
  if (def.versionBound && s.version !== ctx.activeVersion) {
    return {
      status: "not_met",
      value: `Signed off for rules ${s.version ?? "(none)"}, but rules ${ctx.activeVersion} are live`,
      evidence: `A new rules version needs a new sign-off. Previous: ${who}. ${ev}`.trim(),
      updatedAt: s.recordedAt,
    };
  }
  if (def.maxAgeDays) {
    const ageDays = (ctx.now.getTime() - Date.parse(`${s.date}T00:00:00Z`)) / 86_400_000;
    if (ageDays > def.maxAgeDays) return { status: "not_met", value: `Last passed ${s.date}: older than ${def.maxAgeDays} days`, evidence: `Repeat it. Previous: ${who}. ${ev}`.trim(), updatedAt: s.recordedAt };
  }
  return { status: "met", value: `Signed off by ${who}${def.versionBound ? ` for rules ${s.version}` : ""}`, evidence: ev, updatedAt: s.recordedAt };
}

/**
 * Computes every gate. Read-only: never writes to the database. `simpleAuth` is the app's
 * config.simpleAuth (launch-gates.ts passes it); the CLI reads SIMPLE_AUTH the same way.
 */
export async function evaluateGates(db: Db, now = new Date(), opts: { simpleAuth?: boolean; recommender?: "rules" | "ml" | "ab" } = {}): Promise<GateReport> {
  const simpleAuth = opts.simpleAuth ?? simpleAuthFromEnv();
  const recommender = opts.recommender ?? recommenderFromEnv();
  const [liveRanker] =
    recommender === "rules"
      ? []
      : await db.select({ version: schema.recModels.version }).from(schema.recModels).where(and(eq(schema.recModels.kind, "ranker"), eq(schema.recModels.status, "live"))).limit(1);
  const { active } = await activeRulesVersion(db);
  const signoffs = await readSignoffs(db);
  const results: GateResult[] = [];

  // Measured: SKUs checked against the pack (catalogue-counts.ts: bulk-verified and auto-checked
  // imports and demo data don't count).
  const skus = (await countTrust(db, false)).packChecked;

  // Measured: not-found rate (14 days including today, UTC).
  const from14 = isoDay(new Date(now.getTime() - 13 * 86_400_000));
  const lookups = await db
    .select({ outcome: schema.lookupStats.outcome, n: sql<number>`sum(${schema.lookupStats.count})::int` })
    .from(schema.lookupStats)
    .where(gte(schema.lookupStats.day, from14))
    .groupBy(schema.lookupStats.outcome);
  const lc = Object.fromEntries(lookups.map((r) => [r.outcome, Number(r.n)])) as Record<string, number>;
  const nf = notFoundRate({ hit: lc.hit ?? 0, offHit: lc.off_hit ?? 0, miss: lc.miss ?? 0 });

  // Measured: review turnaround (decisions in 30 days; starts looked up 90 days back).
  const since30 = new Date(now.getTime() - 30 * 86_400_000);
  const since90 = new Date(now.getTime() - 90 * 86_400_000);
  const ev = await db
    .select({ target: schema.auditLog.target, action: schema.auditLog.action, at: schema.auditLog.createdAt })
    .from(schema.auditLog)
    .where(and(inArray(schema.auditLog.action, [...REVIEW_STARTS, ...REVIEW_DECISIONS, ...REVIEW_CANCELS]), gte(schema.auditLog.createdAt, since90)));
  const rt = reviewTurnaround(
    ev.filter((e): e is ReviewEvent => typeof e.target === "string" && e.target.startsWith("submission:")),
    since30,
    now,
  );
  const [lastLookupDay] = rowsOf<{ d: string | null }>(await db.execute(sql`SELECT max(day)::text AS d FROM lookup_stats`));

  for (const def of GATES) {
    const s = signoffs.get(def.id) ?? null;
    let r: Pick<GateResult, "status" | "value" | "evidence" | "updatedAt">;
    switch (def.id) {
      case "verified_skus":
        r = {
          status: skus >= SKU_TARGET ? "met" : "not_met",
          value: `${skus} checked against the pack`,
          evidence: skus >= SKU_TARGET ? "Live count." : `${SKU_TARGET - skus} more needed (seeding sprint: /admin/import).`,
          updatedAt: now,
        };
        break;
      case "email_verification":
        r = simpleAuth
          ? { status: "not_met", value: "Off: direct sign-up", evidence: EMAIL_VERIFICATION_OFF, updatedAt: now }
          : { status: "met", value: "On: confirm by email", evidence: "New accounts confirm their email address before they can sign in.", updatedAt: now };
        break;
      case "learned_ranking":
        if (recommender === "rules") {
          r = { status: "met", value: "Not in use: RECOMMENDER is rules", evidence: "Options are ordered by the published rules alone.", updatedAt: now };
          break;
        }
        r = signoffResult(def, s ?? undefined, { activeVersion: active, now });
        if (!liveRanker) {
          r = { ...r, status: "not_met", value: `RECOMMENDER is ${recommender}, but no ranking model is live`, evidence: "Promote a model (services/recommender/README.md) or set RECOMMENDER=rules." };
        } else if (r.status === "met" && !`${s?.evidence ?? ""} ${s?.note ?? ""}`.includes(liveRanker.version)) {
          r = { ...r, status: "not_met", value: `Signed off, but not for the live model ${liveRanker.version}`, evidence: `Run the audit with --ranker ml against ${liveRanker.version} and record a sign-off whose evidence names it. ${r.evidence}` };
        } else if (r.status === "met") {
          r = { ...r, value: `${r.value}; live model ${liveRanker.version}` };
        }
        break;
      case "not_found_rate":
        r =
          nf.rate === null || nf.total < NOT_FOUND_MIN_LOOKUPS
            ? {
                status: "unknown",
                value: nf.rate === null ? "No lookups in 14 days" : `${Math.round(nf.rate * 100)}% of ${nf.total} lookups`,
                evidence: `Needs at least ${NOT_FOUND_MIN_LOOKUPS} lookups (beta traffic) to judge.`,
                updatedAt: lastLookupDay?.d ? new Date(`${lastLookupDay.d}T00:00:00Z`) : null,
              }
            : {
                status: nf.rate < NOT_FOUND_MAX ? "met" : "not_met",
                value: `${(nf.rate * 100).toFixed(1)}% of ${nf.total} lookups`,
                evidence: `Found ${lc.hit ?? 0}, via Open Food Facts ${lc.off_hit ?? 0}, not found ${lc.miss ?? 0} (mistyped ${lc.invalid ?? 0}, excluded).`,
                updatedAt: lastLookupDay?.d ? new Date(`${lastLookupDay.d}T00:00:00Z`) : null,
              };
        break;
      case "review_turnaround":
        r =
          rt.medianHours === null
            ? {
                status: "unknown",
                value: "No review decisions in 30 days",
                evidence: `${rt.waiting} submission(s) waiting${rt.waitingOverTarget ? `, ${rt.waitingOverTarget} for more than ${TURNAROUND_MAX_HOURS} h` : ""}.`,
                updatedAt: now,
              }
            : {
                status: rt.medianHours < TURNAROUND_MAX_HOURS ? "met" : "not_met",
                value: `Median ${fmtHours(rt.medianHours)} over ${rt.hours.length} decision(s)`,
                evidence: `${rt.waiting} waiting now${rt.waitingOverTarget ? `, ${rt.waitingOverTarget} already over ${TURNAROUND_MAX_HOURS} h (not in the median yet)` : ""}.`,
                updatedAt: now,
              };
        break;
      default:
        r = signoffResult(def, s ?? undefined, { activeVersion: active, now });
        // The public documents must actually be final, whatever was recorded.
        if (def.id === "dpia_privacy" && LEGAL_DOCS.privacy.status === "draft" && r.status === "met") {
          r = { ...r, status: "not_met", value: `${r.value}; but /privacy is still marked draft`, evidence: `Publish the final policy (src/lib/legal.ts). ${r.evidence}` };
        }
        if (def.id === "legal_review" && (LEGAL_DOCS.terms.status === "draft" || LEGAL_DOCS.disclosure.status === "draft") && r.status === "met") {
          r = { ...r, status: "not_met", value: `${r.value}; but /terms or /disclosure is still marked draft`, evidence: `Publish the final texts (src/lib/legal.ts). ${r.evidence}` };
        }
    }
    results.push({ ...def, ...r, signoff: s });
  }

  return {
    generatedAt: now,
    activeRulesVersion: active,
    gates: results,
    allMet: results.every((g) => g.status === "met"),
    planGatesMet: results.filter((g) => g.planGate).every((g) => g.status === "met"),
  };
}

/** Plain-text table for the CLI. */
export function formatReport(report: GateReport): string {
  const mark = { met: "MET    ", not_met: "NOT MET", unknown: "UNKNOWN" } as const;
  const lines = [`NutriLens launch gates — ${report.generatedAt.toISOString()} — live rules ${report.activeRulesVersion}`, ""];
  for (const g of report.gates) {
    lines.push(`[${mark[g.status]}] ${g.planGate ? "*" : " "} ${g.title}`);
    lines.push(`             ${g.value}${g.evidence ? ` — ${g.evidence}` : ""}`);
  }
  lines.push("", "* = launch gate in IMPLEMENTATION_PLAN.md §6; others are Phase 8 readiness items.");
  lines.push(report.allMet ? "All gates met." : `${report.gates.filter((g) => g.status !== "met").length} gate(s) not met.`);
  return lines.join("\n");
}
