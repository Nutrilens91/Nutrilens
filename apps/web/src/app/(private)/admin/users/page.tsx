import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import f from "@/components/forms.module.css";
import s from "@/components/ui.module.css";
import { requireStaff } from "@/server/session";
import { listUsers, parseUserFilters, ROLE_LABEL, roleCounts } from "@/server/users-admin";

export const metadata: Metadata = { title: "Users and roles", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Users and roles (A6). Admin only. Account fields only: health data is never shown here. */
export default async function UsersPage({ searchParams }: Props) {
  const session = await requireStaff();
  if (session.role !== "admin") notFound();
  const filters = parseUserFilters(await searchParams);
  const [page, counts] = await Promise.all([listUsers(session, filters), roleCounts(session)]);
  if (!page || !counts) notFound();
  const keep = { ...(filters.q ? { q: filters.q } : {}), ...(filters.role ? { role: filters.role } : {}), ...(filters.suspended ? { suspended: "1" } : {}) };

  return (
    <div className={s.pageWide}>
      <h1 className={s.h1}>Users and roles</h1>
      <p className={s.lead}>
        {counts.admin} admin{counts.admin === 1 ? "" : "s"} · {counts.reviewer} reviewer{counts.reviewer === 1 ? "" : "s"} · {counts.user} shopper
        {counts.user === 1 ? "" : "s"}. Open an account to change its role, stop it submitting products, reset two-step verification or sign it
        out. Every change is in the <Link href="/admin/audit?action=role.">audit log</Link>.
      </p>

      <form method="get" role="search" className={s.row3}>
        <label className={f.field}>
          Email, phone or account id
          <input className={f.input} name="q" defaultValue={filters.q} maxLength={80} />
        </label>
        <label className={f.field}>
          Role
          <select className={f.input} name="role" defaultValue={filters.role ?? ""}>
            <option value="">Any</option>
            <option value="admin">Admin</option>
            <option value="reviewer">Reviewer</option>
            <option value="user">Shopper</option>
          </select>
        </label>
        <label className={f.field}>
          <span>
            <input type="checkbox" name="suspended" value="1" defaultChecked={filters.suspended} /> Stopped from submitting only
          </span>
        </label>
        <button className={s.btnSecondary} type="submit">
          Search
        </button>
      </form>

      {page.items.length === 0 ? (
        <p className={s.lead}>No accounts match.</p>
      ) : (
        <table className={s.table}>
          <thead>
            <tr>
              <th scope="col">Account</th>
              <th scope="col">Role</th>
              <th scope="col">Two-step</th>
              <th scope="col">Status</th>
              <th scope="col">Joined</th>
            </tr>
          </thead>
          <tbody>
            {page.items.map((u) => (
              <tr key={u.id}>
                <td>
                  <Link href={`/admin/users/${u.id}`}>{u.email ?? u.phone ?? "No email or phone"}</Link>
                  {u.id === session.userId && " (you)"}
                </td>
                <td>{ROLE_LABEL[u.role]}</td>
                <td>{u.mfaEnabled ? "On" : "Off"}</td>
                <td>
                  {[!u.verified && "Not verified", u.submittingSuspended && "Stopped from submitting"].filter(Boolean).join(" · ") || "OK"}
                </td>
                <td>{u.createdAt.toLocaleDateString("en-NG", { dateStyle: "medium" })}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {page.next && <Link href={`/admin/users?${new URLSearchParams({ ...keep, before: page.next })}`}>Older accounts</Link>}
    </div>
  );
}
