import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import f from "@/components/forms.module.css";
import s from "@/components/ui.module.css";
import { getPartner } from "@/server/offers";
import { requireStaff } from "@/server/session";
import { editPartnerAction } from "../actions";
import { PartnerFields } from "../partner-fields";

export const metadata: Metadata = { title: "Partner", robots: { index: false } };

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function PartnerPage({ params, searchParams }: Props) {
  const session = await requireStaff();
  if (session.role !== "admin") notFound();
  const partner = await getPartner((await params).id);
  if (!partner) notFound();
  const sp = await searchParams;
  return (
    <div className={s.page}>
      <p className={s.kicker}>
        <Link href="/admin/partners">Partners</Link> · {partner.id}
      </p>
      <h1 className={s.h1}>{partner.name}</h1>
      {(sp.m === "created" || sp.m === "saved") && (
        <p role="status" className={f.success}>
          {sp.m === "created" ? "Partner added." : "Saved."}
        </p>
      )}
      <ActionForm action={editPartnerAction.bind(null, partner.id)} submitLabel="Save partner">
        <PartnerFields initial={partner} />
      </ActionForm>
    </div>
  );
}
