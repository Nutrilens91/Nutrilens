import "server-only";
import { config } from "./config";
import { getDb } from "./db";
import { activeRulesVersion, evaluateGates, parseSignoff, SIGNOFF_ACTION, type GateReport } from "./launch-gates-core";
import { audit } from "./ops";
import type { Session } from "./session";

/**
 * Launch-gates dashboard (Phase 8). The logic lives in launch-gates-core.ts so the release CLI
 * (`npm run launch:check`) computes exactly the same thing; this file adds the app's database
 * handle, the session checks and the audit trail.
 */

export { GATES, type GateId, type GateResult, type GateReport, type GateStatus } from "./launch-gates-core";

export async function launchGates(): Promise<GateReport> {
  return evaluateGates(await getDb(), new Date(), { simpleAuth: config.simpleAuth, recommender: config.recommender });
}

export async function rulesVersionsForSignoff(): Promise<{ active: string; known: string[] }> {
  const { active, known } = await activeRulesVersion(await getDb());
  return { active, known: [...known] };
}

/**
 * Records a person's sign-off (or a "not met" finding) as an append-only audit entry.
 * Admins only; the page re-checks fresh two-step verification (requireStaff).
 */
export async function recordSignoff(session: Session, fields: Record<string, unknown>): Promise<{ ok: true } | { ok: false; error: string }> {
  if (session.role !== "admin") return { ok: false, error: "Only admins can record launch sign-offs." };
  const { known } = await activeRulesVersion(await getDb());
  const parsed = parseSignoff(fields, { knownVersions: known, today: new Date().toISOString().slice(0, 10) });
  if (!parsed.ok) return parsed;
  const v = parsed.value;
  await audit(SIGNOFF_ACTION, {
    actorId: session.userId,
    target: `launch:${v.gate}`,
    metadata: { gate: v.gate, outcome: v.outcome, version: v.version, signedBy: v.signedBy, date: v.date, note: v.note, evidence: v.evidence },
  });
  return { ok: true };
}
