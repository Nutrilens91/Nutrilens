import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import f from "@/components/forms.module.css";
import s from "@/components/ui.module.css";
import { VersionTable } from "@/components/version-diff";
import { decodeEntities } from "@/lib/admin-text";
import { canSelfApprove, pendingChanges } from "@/server/catalogue-admin";
import { requireStaff } from "@/server/session";
import { approvePending, rejectPending } from "../actions";

export const metadata: Metadata = { title: "Pending changes", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const MESSAGES: Record<string, string> = { approved: "Approved and published.", rejected: "Rejected." };

function age(d: Date): string {
  const h = Math.floor((Date.now() - d.getTime()) / 3_600_000);
  if (h < 1) return "under an hour";
  if (h < 48) return `${h} hour${h === 1 ? "" : "s"}`;
  return `${Math.floor(h / 24)} days`;
}

/**
 * Pending changes (pending issues after Retest 4, F4): every catalogue change waiting for a
 * second reviewer, oldest first, with what it changes, who made it and how long it has waited.
 */
export default async function PendingPage({ searchParams }: Props) {
  const session = await requireStaff();
  const items = await pendingChanges();
  const sp = await searchParams;
  const m = typeof sp.m === "string" ? MESSAGES[sp.m] : undefined;
  const selfApprove = canSelfApprove(session);
  return (
    <div className={s.page}>
      <h1 className={s.h1}>Pending changes ({items.length})</h1>
      {m && (
        <p role="status" className={f.success}>
          {m}
        </p>
      )}
      <p className={s.note}>
        Changes to ingredients, &ldquo;may contain&rdquo;, category, a traffic-light band or the Verified tick wait here for a second reviewer.
        {selfApprove
          ? " Second review is switched off (REQUIRE_SECOND_REVIEW=0): you can approve your own changes with a reason."
          : " You can't approve your own changes."}
      </p>
      {items.length === 0 && <p className={s.lead}>Nothing waiting.</p>}
      {items.map(({ version: v, author, live }) => {
        const own = v.createdBy === session.userId;
        return (
          <section key={v.id} className={s.card} aria-labelledby={`pv-${v.id}`}>
            <h2 id={`pv-${v.id}`} className={s.cardTitle}>
              <Link href={`/admin/products/${v.productId}`}>{decodeEntities(v.name)}</Link> · {decodeEntities(v.brand) || "no brand"} (v{v.versionNo})
            </h2>
            <p className={s.note}>
              {live ? "Change" : "New product"} by {own ? "you" : (author ?? "a former staff member")} · waiting {age(v.createdAt)}
              {v.verifies ? " · marks it as checked against pack" : ""}
            </p>
            <VersionTable before={live} after={v} />
            {v.problems.length > 0 && (
              <div className={f.error}>
                <p>Plausibility checks:</p>
                <ul>
                  {v.problems.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              </div>
            )}
            <div className={s.grid2}>
              {own && !selfApprove ? (
                <p className={s.lead}>Another reviewer has to approve your change.</p>
              ) : (
                <ActionForm action={approvePending.bind(null, v.id)} submitLabel={own ? "Approve my own change" : "Approve"}>
                  <label className={f.field}>
                    {own ? "Why you are approving your own change (required)" : "Note (optional)"}
                    <input className={f.input} name="note" maxLength={480} {...(own ? { required: true, minLength: 5 } : {})} />
                  </label>
                </ActionForm>
              )}
              <ActionForm action={rejectPending.bind(null, v.id)} submitLabel={own ? "Withdraw" : "Reject"} secondary>
                <label className={f.field}>
                  Reason (required)
                  <input className={f.input} name="reason" required minLength={3} maxLength={500} />
                </label>
              </ActionForm>
            </div>
          </section>
        );
      })}
    </div>
  );
}
