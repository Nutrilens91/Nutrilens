import type { Metadata } from "next";
import { ActionForm } from "@/components/action-form";
import f from "@/components/forms.module.css";
import s from "@/components/ui.module.css";
import { analyticsSummary } from "@/server/analytics";
import { GATES, launchGates, rulesVersionsForSignoff, type GateStatus } from "@/server/launch-gates";
import { audit } from "@/server/ops";
import { requireStaff } from "@/server/session";
import { recordSignoffAction } from "./actions";

export const metadata: Metadata = { title: "Launch gates", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const TONE: Record<GateStatus, string | undefined> = { met: s.good, not_met: s.bad, unknown: s.neutral };
const LABEL: Record<GateStatus, string> = { met: "Met", not_met: "Not met", unknown: "Unknown" };
const when = (d: Date | null) => (d ? d.toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" }) : "–");

/**
 * Launch readiness (IMPLEMENTATION_PLAN.md §6 "Launch gates" + Phase 8). Staff with fresh
 * two-step verification can view it; only admins can record sign-offs. The same numbers come
 * out of `npm run launch:check` for release pipelines.
 */
export default async function LaunchPage({ searchParams }: Props) {
  const session = await requireStaff();
  await audit("admin.accessed", { actorId: session.userId, target: "admin:launch" });
  const sp = await searchParams;
  const [report, versions, events] = await Promise.all([launchGates(), rulesVersionsForSignoff(), analyticsSummary(30)]);
  const signoffGates = GATES.filter((g) => g.kind === "signoff");
  const today = new Date().toISOString().slice(0, 10);
  const open = report.gates.filter((g) => g.status !== "met").length;

  return (
    <div className={s.pageWide}>
      <h1 className={s.h1}>Launch gates</h1>
      <p className={s.lead}>
        {report.allMet ? "Every gate is met." : `${open} of ${report.gates.length} gates are not met yet.`} Live rules version:{" "}
        <span className={s.mono}>{report.activeRulesVersion}</span>.
      </p>
      <p className={s.note}>
        Gates that need a person stay &ldquo;Not met&rdquo; until an admin records the evidence below. A new rules version cancels the dietitian and
        native-speaker sign-offs. Starred gates are the plan&apos;s launch gates; the rest are Phase 8 readiness items.
      </p>
      {sp.m === "recorded" && (
        <p role="status" className={f.success}>
          Sign-off recorded in the audit log.
        </p>
      )}

      <table className={s.table}>
        <thead>
          <tr>
            <th scope="col">Gate</th>
            <th scope="col">Status</th>
            <th scope="col">Now</th>
            <th scope="col">Evidence</th>
            <th scope="col">Last updated</th>
          </tr>
        </thead>
        <tbody>
          {report.gates.map((g) => (
            <tr key={g.id}>
              <td>
                <span className={s.listTitle}>
                  {g.planGate ? "★ " : ""}
                  {g.title}
                </span>
                <br />
                <span className={s.listSub}>Target: {g.target}</span>
                <br />
                <span className={s.listSub}>{g.howMeasured}</span>
                {g.guide && (
                  <>
                    <br />
                    <span className={s.listSub}>
                      Guide: <span className={s.mono}>{g.guide}</span>
                    </span>
                  </>
                )}
              </td>
              <td>
                <span className={`${s.pill} ${TONE[g.status]}`}>{LABEL[g.status]}</span>
              </td>
              <td>{g.value}</td>
              <td className={s.preLine}>{g.evidence || "–"}</td>
              <td>{when(g.updatedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <section className={s.card} aria-labelledby="signoff">
        <h2 id="signoff" className={s.cardTitle}>
          Record a sign-off
        </h2>
        {session.role !== "admin" ? (
          <p className={s.note}>Only admins can record sign-offs.</p>
        ) : (
          <ActionForm action={recordSignoffAction} submitLabel="Record sign-off">
            <label className={f.field}>
              Gate
              <select className={f.input} name="gate" required defaultValue="">
                <option value="" disabled>
                  Choose…
                </option>
                {signoffGates.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.title}
                  </option>
                ))}
              </select>
            </label>
            <label className={f.field}>
              Outcome
              <select className={f.input} name="outcome" required defaultValue="met">
                <option value="met">Met</option>
                <option value="not_met">Not met (record a blocker)</option>
              </select>
            </label>
            <label className={f.field}>
              Signed off by
              <span className={f.hint}>The person who did the review (e.g. the dietitian, counsel, or the engineer who ran the drill), and their role.</span>
              <input className={f.input} name="signedBy" required minLength={2} maxLength={100} />
            </label>
            <label className={f.field}>
              Date they signed
              <input className={f.input} name="date" type="date" required max={today} defaultValue={today} />
            </label>
            <label className={f.field}>
              Rules version
              <span className={f.hint}>Dietitian and native-speaker gates only. A draft can be approved before it is published.</span>
              <select className={f.input} name="version" defaultValue={versions.active}>
                {versions.known.map((v) => (
                  <option key={v} value={v}>
                    {v}
                    {v === versions.active ? " (live)" : ""}
                  </option>
                ))}
              </select>
            </label>
            <label className={f.field}>
              Evidence
              <span className={f.hint}>Where the proof is: report file name, ticket, signed PDF location. No personal or health data.</span>
              <input className={f.input} name="evidence" maxLength={300} />
            </label>
            <label className={f.field}>
              Note
              <textarea className={f.input} name="note" rows={3} maxLength={1000} />
            </label>
          </ActionForm>
        )}
      </section>

      <section className={s.stack} aria-labelledby="analytics">
        <h2 id="analytics" className={s.cardTitle}>
          Usage counters, last 30 days
        </h2>
        <p className={s.note}>Daily totals per event, nothing else: no user ids, IP addresses, cookies or products (docs/analytics.md). Days are UTC.</p>
        {events.length === 0 ? (
          <p className={s.lead}>No events counted yet.</p>
        ) : (
          <table className={s.table}>
            <thead>
              <tr>
                <th scope="col">Event</th>
                <th scope="col">Last 7 days</th>
                <th scope="col">Last 30 days</th>
                <th scope="col">Days with events</th>
              </tr>
            </thead>
            <tbody>
              {events.map((e) => (
                <tr key={e.event}>
                  <td className={s.mono}>{e.event}</td>
                  <td>{e.last7}</td>
                  <td>{e.last30}</td>
                  <td>{e.days}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
