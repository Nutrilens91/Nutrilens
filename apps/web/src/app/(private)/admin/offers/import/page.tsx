import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import f from "@/components/forms.module.css";
import s from "@/components/ui.module.css";
import { requireStaff } from "@/server/session";
import { importOffersAction } from "../../partners/actions";

export const metadata: Metadata = { title: "Import prices", robots: { index: false } };

const HEADER = "partner_id,barcode,product_id,price_naira,url,as_of";

/** Price import (A5, D9). Admin only. One offer per partner and product; newer rows replace older prices. */
export default async function ImportOffersPage() {
  const session = await requireStaff();
  if (session.role !== "admin") notFound();
  return (
    <div className={s.page}>
      <h1 className={s.h1}>Import prices</h1>
      <p className={s.lead}>
        Upload partner prices as CSV, up to 2,000 rows. A row for a partner and product we already have replaces the old price. Prices older
        than 14 days are hidden from shoppers, so import fresh prices at least every two weeks.
      </p>
      <section className={s.card}>
        <h2 className={s.cardTitle}>Columns</h2>
        <p className={`${s.note} ${s.mono}`}>{HEADER}</p>
        <p className={s.note}>
          partner_id: an id from <Link href="/admin/partners">Partners</Link>. Give a barcode or a product_id. price_naira: e.g. 1250 or
          1,250.50. url: https, on the partner&apos;s own website. as_of: the date the price was checked (e.g. 2026-11-10), not in the future.
        </p>
      </section>
      <ActionForm action={importOffersAction} submitLabel="Import prices">
        <label className={f.field}>
          CSV file
          <input className={f.input} type="file" name="file" accept=".csv,text/csv" />
        </label>
        <label className={f.field}>
          Or paste CSV
          <textarea className={f.input} name="csv" rows={6} />
        </label>
      </ActionForm>
    </div>
  );
}
