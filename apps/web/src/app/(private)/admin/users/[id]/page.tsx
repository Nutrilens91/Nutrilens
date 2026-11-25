import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import f from "@/components/forms.module.css";
import s from "@/components/ui.module.css";
import { requireStaff } from "@/server/session";
import { getUserForAdmin, ROLE_LABEL } from "@/server/users-admin";
import { resetMfaAction, setRoleAction, setSuspendedAction, signOutAction } from "../actions";

export const metadata: Metadata = { title: "Account", robots: { index: false } };

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const DONE: Record<string, string> = {
  promoted: "Role changed. They must set up two-step verification before they can open the admin pages.",
  demoted: "Staff role removed. Their claimed reviews were released and they were signed out everywhere.",
  mfa: "Two-step verification cleared and every session ended. They set it up again at their next staff sign-in.",
  signed_out: "Signed out on every device.",
  suspended: "This account can no longer submit products.",
  restored: "This account can submit products again.",
};

const when = (d: Date | null) => (d ? d.toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" }) : "never");

/** One account (A6). Admin only. Account fields and the submitter record only: no health data. */
export default async function UserPage({ params, searchParams }: Props) {
  const session = await requireStaff();
  if (session.role !== "admin") notFound();
  const u = await getUserForAdmin(session, (await params).id);
  if (!u) notFound();
  const sp = await searchParams;
  const done = typeof sp.m === "string" ? DONE[sp.m] : undefined;
  const self = u.id === session.userId;
  const staff = u.role !== "user";

  return (
    <div className={s.page}>
      <p className={s.kicker}>
        <Link href="/admin/users">Users and roles</Link> · {ROLE_LABEL[u.role]}
      </p>
      <h1 className={s.h1}>{u.email ?? u.phone ?? "No email or phone"}</h1>
      {done && (
        <p role="status" className={f.success}>
          {done}
        </p>
      )}

      <section className={s.card} aria-labelledby="acct">
        <h2 id="acct" className={s.cardTitle}>
          Account
        </h2>
        <dl className={s.rows}>
          <div className={s.row}>
            <dt>Account id</dt>
            <dd className={s.mono}>{u.id}</dd>
          </div>
          <div className={s.row}>
            <dt>Email</dt>
            <dd>{u.email ?? "–"}</dd>
          </div>
          <div className={s.row}>
            <dt>Phone</dt>
            <dd>{u.phone ?? "–"}</dd>
          </div>
          <div className={s.row}>
            <dt>Verified</dt>
            <dd>{u.verified ? "Yes" : "No"}</dd>
          </div>
          <div className={s.row}>
            <dt>Finished onboarding</dt>
            <dd>{u.onboarded ? "Yes" : "No"}</dd>
          </div>
          <div className={s.row}>
            <dt>Two-step verification</dt>
            <dd>{u.mfaEnabled ? "On" : "Off"}</dd>
          </div>
          <div className={s.row}>
            <dt>Signed in on</dt>
            <dd>
              {u.activeSessions} device{u.activeSessions === 1 ? "" : "s"} · latest sign-in {when(u.lastSignIn)}
            </dd>
          </div>
          <div className={s.row}>
            <dt>Joined</dt>
            <dd>{when(u.createdAt)}</dd>
          </div>
        </dl>
      </section>

      <section className={s.card} aria-labelledby="rec">
        <h2 id="rec" className={s.cardTitle}>
          Submitter record
        </h2>
        <p>
          {u.record.approved} approved · {u.record.rejected} rejected · {u.record.total} sent. Daily limit: {u.record.dailyLimit}.
          {u.submittingSuspended && " Stopped from submitting."}
        </p>
        {!self && (
          <ActionForm action={setSuspendedAction.bind(null, u.id, !u.submittingSuspended)} submitLabel={u.submittingSuspended ? "Allow submitting again" : "Stop this account submitting"} secondary />
        )}
      </section>

      <section className={s.card} aria-labelledby="role">
        <h2 id="role" className={s.cardTitle}>
          Role
        </h2>
        {self ? (
          <p className={s.note}>You can&apos;t change your own role. Another admin has to.</p>
        ) : (
          <ActionForm action={setRoleAction.bind(null, u.id)} submitLabel="Change role">
            <label className={f.field}>
              New role
              <select className={f.input} name="role" defaultValue={u.role}>
                <option value="user">Shopper (no staff access)</option>
                <option value="reviewer">Reviewer: review queue, catalogue editor, rules drafts</option>
                <option value="admin">Admin: everything, including users, partners and categories</option>
              </select>
            </label>
            <label className={f.field}>
              Reason (goes in the audit log)
              <input className={f.input} name="reason" required minLength={3} maxLength={300} />
            </label>
            <p className={f.hint}>
              New staff must set up two-step verification at their next visit to the admin pages. Removing a staff role releases their claimed reviews
              {u.openClaims ? ` (${u.openClaims} now)` : ""} and signs them out everywhere. There must always be at least one admin.
            </p>
          </ActionForm>
        )}
      </section>

      {!self && (
        <section className={s.card} aria-labelledby="sec">
          <h2 id="sec" className={s.cardTitle}>
            Security
          </h2>
          {u.mfaEnabled && (
            <ActionForm action={resetMfaAction.bind(null, u.id)} submitLabel="Reset two-step verification" secondary>
              <p className={s.note}>
                For a lost or replaced phone. Clears their authenticator code and signs them out{staff ? "; they set it up again before using the admin pages" : ""}.
                Confirm who they are first (for example on a call), not only by email.
              </p>
              <label className={f.field}>
                Reason (goes in the audit log)
                <input className={f.input} name="reason" required minLength={3} maxLength={300} />
              </label>
            </ActionForm>
          )}
          <ActionForm action={signOutAction.bind(null, u.id)} submitLabel="Sign out on every device" secondary />
        </section>
      )}

      <section className={s.stack} aria-labelledby="hist">
        <h2 id="hist" className={s.cardTitle}>
          History
        </h2>
        {u.history.length === 0 ? (
          <p className={s.note}>No staff actions on this account yet.</p>
        ) : (
          <table className={s.table}>
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Who</th>
                <th scope="col">Action</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody>
              {u.history.map((h) => (
                <tr key={h.id}>
                  <td>{when(h.at)}</td>
                  <td>{h.by ?? "system"}</td>
                  <td className={s.mono}>{h.action}</td>
                  <td className={s.mono}>{h.metadata ? JSON.stringify(h.metadata).slice(0, 200) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
