import type { Metadata } from "next";
import Link from "next/link";
import f from "@/components/forms.module.css";
import s from "@/components/ui.module.css";
import { auditEntries } from "@/server/review";
import { requireStaff } from "@/server/session";

export const metadata: Metadata = { title: "Audit log", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** A7/S6: append-only record of review, catalogue, rules, role and data actions. */
export default async function AuditPage({ searchParams }: Props) {
  await requireStaff();
  const sp = await searchParams;
  const action = typeof sp.action === "string" ? sp.action.slice(0, 60) : "";
  const target = typeof sp.target === "string" ? sp.target.slice(0, 120) : "";
  const before = typeof sp.before === "string" && /^\d+$/.test(sp.before) ? Number(sp.before) : undefined;
  const rows = await auditEntries({ action, target, before, limit: 100 });
  const last = rows.at(-1)?.e.id;
  return (
    <div className={s.pageWide}>
      <h1 className={s.h1}>Audit log</h1>
      <p className={s.note}>Entries can&apos;t be changed or deleted, even by the database owner. A copy is exported to storage every night.</p>
      <form method="get" className={s.row3}>
        <label className={f.field}>
          Action starts with
          <input className={f.input} name="action" defaultValue={action} placeholder="submission." />
        </label>
        <label className={f.field}>
          Target
          <input className={f.input} name="target" defaultValue={target} placeholder="submission:…" />
        </label>
        <button className={s.btnSecondary} type="submit">
          Filter
        </button>
      </form>
      <table className={s.table}>
        <thead>
          <tr>
            <th scope="col">When</th>
            <th scope="col">Who</th>
            <th scope="col">Action</th>
            <th scope="col">Target</th>
            <th scope="col">Details</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ e, email }) => (
            <tr key={e.id}>
              <td>{e.createdAt.toLocaleString("en-NG", { dateStyle: "short", timeStyle: "medium" })}</td>
              <td>{e.actorId ? (email ?? "deleted account") : "system"}</td>
              <td className={s.mono}>{e.action}</td>
              <td className={s.mono}>{e.target}</td>
              <td className={`${s.mono} ${s.wrapAny}`}>{e.metadata ? JSON.stringify(e.metadata).slice(0, 160) : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 100 && last && (
        <Link href={`/admin/audit?${new URLSearchParams({ ...(action ? { action } : {}), ...(target ? { target } : {}), before: String(last) })}`}>Older entries</Link>
      )}
    </div>
  );
}
