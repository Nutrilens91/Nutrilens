import type { Metadata } from "next";
import Link from "next/link";
import f from "@/components/forms.module.css";
import s from "@/components/ui.module.css";
import { adminListProducts } from "@/server/catalogue-admin";
import { requireStaff } from "@/server/session";

export const metadata: Metadata = { title: "Products", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const STATUS: Record<string, string> = { verified: "Verified", unverified: "Unverified", pending: "New, awaiting review", rejected: "Rejected" };

export default async function AdminProductsPage({ searchParams }: Props) {
  await requireStaff();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.slice(0, 80) : "";
  const rows = await adminListProducts(q);
  return (
    <div className={s.page}>
      <h1 className={s.h1}>Products</h1>
      <form method="get" role="search" className={s.searchRow}>
        <label className="visually-hidden" htmlFor="aq">
          Search by name, brand, id or barcode
        </label>
        <input id="aq" name="q" defaultValue={q} className={f.input} placeholder="Name, brand, id or barcode" />
        <button className={s.btnSecondary} type="submit">
          Search
        </button>
      </form>
      <Link className={s.btn} href="/admin/products/new">
        New product
      </Link>
      {rows.length === 0 && <p className={s.lead}>No products found.</p>}
      {rows.map(({ p, v }) => (
        <Link key={p.id} href={`/admin/products/${p.id}`} className={s.listItem}>
          <span>
            <span className={s.listTitle}>{v.name}</span>
            <br />
            <span className={s.listSub}>
              {v.brand} · {p.id}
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
