import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import f from "@/components/forms.module.css";
import s from "@/components/ui.module.css";
import { adminListRemoved } from "@/server/catalogue-admin";
import { requireStaff } from "@/server/session";
import { restoreProductAction } from "../actions";

export const metadata: Metadata = { title: "Removed products", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const REASON: Record<string, string> = {
  no_ingredients: "No ingredient list (clean-up)",
  too_few_ingredients: "Too short an ingredient list (clean-up)",
};

/**
 * Removed products (pending issues after Retest 4, F5): what the clean-up of 26 November and
 * reviewers took out of the catalogue, with a Restore button (admins). Restoring reads
 * removed_products and writes restored_products, so a later clean-up leaves the product alone.
 */
export default async function RemovedPage({ searchParams }: Props) {
  const session = await requireStaff();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.slice(0, 80) : "";
  const { total, items } = await adminListRemoved(session, q);
  const admin = session.role === "admin";
  return (
    <div className={s.page}>
      <h1 className={s.h1}>Removed products ({total})</h1>
      <p className={s.note}>
        Shoppers who scan or search for these barcodes are told NutriLens can&apos;t check the product. Restoring brings a product back as
        Community data; one with no ingredient list then waits in the <Link href="/admin/verify?missing=ingredients">pack-check queue</Link>.
        {admin ? "" : " Only admins can restore."}
      </p>
      <form method="get" action="/admin/removed" className={s.searchRow} role="search">
        <label className="visually-hidden" htmlFor="rq">
          Search removed products
        </label>
        <input id="rq" name="q" type="search" defaultValue={q} className={f.input} placeholder="Name, brand, barcode or id" />
        <button className={s.btnSecondary} type="submit">
          Search
        </button>
      </form>
      {items.length === 0 && <p className={s.lead}>{q ? <>No removed product matches &ldquo;{q}&rdquo;.</> : "Nothing has been removed."}</p>}
      {items.length > 0 && (
        <table className={s.table}>
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col">Barcode</th>
              <th scope="col">Why</th>
              <th scope="col">Removed</th>
              {admin && <th scope="col">Restore</th>}
            </tr>
          </thead>
          <tbody>
            {items.map((r) => (
              <tr key={r.productId}>
                <th scope="row">
                  <Link href={`/admin/products/${r.productId}`}>{r.name || r.productId}</Link>
                  {r.brand ? ` · ${r.brand}` : ""}
                  {r.categoryId ? <span className={s.listSub}> · {r.categoryId}</span> : null}
                </th>
                <td>{r.barcode ?? ""}</td>
                <td>{REASON[r.reason] ?? r.reason.replace(/^rejected: /, "Rejected: ")}</td>
                <td>{r.removedAt.toLocaleDateString("en-NG", { dateStyle: "medium" })}</td>
                {admin && (
                  <td>
                    <ActionForm action={restoreProductAction.bind(null, r.productId)} submitLabel="Restore" secondary />
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {items.length === 100 && <p className={s.note}>Showing the first 100. Search to narrow it down.</p>}
    </div>
  );
}
