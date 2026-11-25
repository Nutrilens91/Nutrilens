import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import f from "@/components/forms.module.css";
import s from "@/components/ui.module.css";
import { adminListOffers, formatNaira } from "@/server/offers";
import { requireStaff } from "@/server/session";
import { setOfferActiveAction } from "../partners/actions";

export const metadata: Metadata = { title: "Offers", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Stored offers with clicks over the last 30 days (counts only: no user data). Admin only. */
export default async function OffersPage({ searchParams }: Props) {
  const session = await requireStaff();
  if (session.role !== "admin") notFound();
  const sp = await searchParams;
  const offers = await adminListOffers();
  return (
    <div className={s.page}>
      <h1 className={s.h1}>Offers</h1>
      <p className={s.lead}>
        Shoppers only see active offers from active partners with a price checked in the last 14 days. <Link href="/admin/offers/import">Import prices</Link>
      </p>
      {sp.m === "updated" && (
        <p role="status" className={f.success}>
          Offer updated.
        </p>
      )}
      {offers.length === 0 ? (
        <p className={s.lead}>No offers yet.</p>
      ) : (
        <table className={s.table}>
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col">Partner</th>
              <th scope="col">Price</th>
              <th scope="col">As of</th>
              <th scope="col">Clicks (30 days)</th>
              <th scope="col">Shown</th>
            </tr>
          </thead>
          <tbody>
            {offers.map(({ o, partner, clicks, fresh }) => (
              <tr key={o.id}>
                <th scope="row">
                  <Link href={`/admin/products/${o.productId}`}>{o.productId}</Link>
                </th>
                <td>{partner}</td>
                <td>{formatNaira(o.priceKobo)}</td>
                <td>{o.asOf.toLocaleDateString("en-NG", { dateStyle: "medium" })}</td>
                <td>{clicks}</td>
                <td>
                  {o.active ? (fresh ? "Yes" : "No (price too old)") : "No (turned off)"}
                  <form action={setOfferActiveAction.bind(null, o.id, !o.active)} className={s.listForm}>
                    <button className={s.textButton} type="submit">
                      {o.active ? "Turn off" : "Turn on"}
                    </button>
                  </form>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
