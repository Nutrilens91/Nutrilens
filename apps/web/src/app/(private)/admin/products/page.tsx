import type { Metadata } from "next";
import Link from "next/link";
import f from "@/components/forms.module.css";
import s from "@/components/ui.module.css";
import { decodeEntities } from "@/lib/admin-text";
import { adminListProductsFiltered, parseProductFilter, PRODUCT_FILTERS, type ProductFilter } from "@/server/catalogue-admin";
import { catalogueCounts } from "@/server/catalogue-counts";
import { requireStaff } from "@/server/session";

export const metadata: Metadata = { title: "Products", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const STATUS: Record<string, string> = { verified: "Verified", unverified: "Unverified", pending: "New, awaiting review", rejected: "Rejected" };

/**
 * Staff product list. Defaults to products in the catalogue (not rejected ones); the filters
 * (plain links, ?status=) count with the same definitions as the dashboard (catalogue-counts.ts).
 */
export default async function AdminProductsPage({ searchParams }: Props) {
  await requireStaff();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.slice(0, 80) : "";
  const filter = parseProductFilter(sp.status);
  const [{ rows, total }, counts] = await Promise.all([adminListProductsFiltered(q, filter), catalogueCounts()]);
  const figure: Partial<Record<ProductFilter, number>> = {
    live: counts.live,
    verified: counts.packChecked,
    unverified: counts.notYetChecked,
    under_review: counts.underReview,
    pending: counts.pending,
    rejected: counts.rejected,
  };
  const href = (status: ProductFilter) => {
    const u = new URLSearchParams({ ...(q ? { q } : {}), ...(status !== "live" ? { status } : {}) });
    const qs = u.toString();
    return `/admin/products${qs ? `?${qs}` : ""}`;
  };
  return (
    <div className={s.page}>
      <div className={s.pageHead}>
        <h1 className={s.h1}>Products</h1>
        <Link className={s.btn} href="/admin/products/new">
          New product
        </Link>
      </div>
      <nav aria-label="Filter by status" className={s.row3}>
        {(Object.keys(PRODUCT_FILTERS) as ProductFilter[]).map((k) => (
          <Link key={k} href={href(k)} className={k === filter ? s.btn : s.btnSecondary} aria-current={k === filter ? "page" : undefined}>
            {PRODUCT_FILTERS[k]}
            {figure[k] !== undefined ? ` (${figure[k]})` : ""}
          </Link>
        ))}
      </nav>
      <form method="get" role="search" className={s.searchRow}>
        <label className="visually-hidden" htmlFor="aq">
          Search by name, brand, id or barcode
        </label>
        <input id="aq" name="q" defaultValue={q} className={f.input} placeholder="Name, brand, id or barcode" />
        {filter !== "live" && <input type="hidden" name="status" value={filter} />}
        <button className={s.btnSecondary} type="submit">
          Search
        </button>
      </form>
      <p className={s.note}>
        {PRODUCT_FILTERS[filter]}
        {q ? ` matching “${q}”` : ""}: {total} product{total === 1 ? "" : "s"}
        {rows.length < total ? `, newest change first; showing ${rows.length}` : ""}.
      </p>
      {rows.length === 0 && <p className={s.lead}>No products found.</p>}
      {rows.map(({ p, v }) => (
        <Link key={p.id} href={`/admin/products/${p.id}`} className={s.listItem}>
          <span>
            <span className={s.listTitle}>{decodeEntities(v.name)}</span>
            <br />
            <span className={s.listSub}>
              {decodeEntities(v.brand)} · {p.id}
              {p.barcode ? ` · ${p.barcode}` : ""}
              {p.mergedIntoId ? ` · merged into ${p.mergedIntoId}` : ""}
            </span>
          </span>
          <span className={s.listSub}>
            {STATUS[p.status]} · {p.source === "off" ? "Open Food Facts" : p.source === "foodinfo" ? "Foodinfo" : "NutriLens"}
          </span>
        </Link>
      ))}
    </div>
  );
}
