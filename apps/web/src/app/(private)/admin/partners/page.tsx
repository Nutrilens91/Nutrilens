import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import s from "@/components/ui.module.css";
import { listPartners } from "@/server/offers";
import { requireStaff } from "@/server/session";
import { createPartnerAction } from "./actions";
import { PartnerFields } from "./partner-fields";

export const metadata: Metadata = { title: "Partners", robots: { index: false } };

/** Partner shops (A5). Admin only. Partners never get catalogue access (C2). */
export default async function PartnersPage() {
  const session = await requireStaff();
  if (session.role !== "admin") notFound();
  const partners = await listPartners();
  return (
    <div className={s.page}>
      <h1 className={s.h1}>Partners</h1>
      <p className={s.lead}>
        Shops whose prices we show under &ldquo;Where to buy&rdquo;. Offers never change scores or alternatives. Import prices on the{" "}
        <Link href="/admin/offers/import">price import</Link> page; see clicks on <Link href="/admin/offers">Offers</Link>.
      </p>

      {partners.length === 0 && <p className={s.lead}>No partners yet.</p>}
      {partners.map((p) => (
        <Link key={p.id} href={`/admin/partners/${p.id}`} className={s.listItem}>
          <span>
            <span className={s.listTitle}>{p.name}</span>
            <br />
            <span className={s.listSub}>
              {p.id} · {p.website}
            </span>
          </span>
          <span className={s.listSub}>{p.active ? "Active" : "Off"}</span>
        </Link>
      ))}

      <section className={s.card}>
        <h2 className={s.cardTitle}>Add a partner</h2>
        <ActionForm action={createPartnerAction} submitLabel="Add partner">
          <PartnerFields />
        </ActionForm>
      </section>
    </div>
  );
}
