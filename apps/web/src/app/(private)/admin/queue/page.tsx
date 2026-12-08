import type { Metadata } from "next";
import Link from "next/link";
import f from "@/components/forms.module.css";
import s from "@/components/ui.module.css";
import { reviewQueue } from "@/server/review";
import { requireStaff } from "@/server/session";

export const metadata: Metadata = { title: "Review queue", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const MESSAGES: Record<string, string> = {
  fix_requested: "Fix requested; the submitter has been told.",
  rejected: "Rejected; the submitter has been told.",
  duplicate: "Marked as a duplicate.",
  resolved: "Report resolved.",
  dismissed: "Report dismissed.",
};

/** A1: submissions and reports. Allergen reports first; then submitters with a good record. */
export default async function QueuePage({ searchParams }: Props) {
  const session = await requireStaff();
  const items = await reviewQueue(session);
  const sp = await searchParams;
  const m = typeof sp.m === "string" ? MESSAGES[sp.m] : undefined;
  return (
    <div className={s.page}>
      <h1 className={s.h1}>Review queue</h1>
      {m && (
        <p role="status" className={f.success}>
          {m}
        </p>
      )}
      <p className={s.note}>
        Open an item to claim it for 30 minutes, so no one else works on it at the same time. Approved submissions also need a second
        reviewer on the product page.
      </p>
      {items.length === 0 && <p className={s.lead}>Nothing waiting. Thank you!</p>}
      {items.map((i) => (
        <Link key={`${i.type}-${i.id}`} href={`/admin/queue/${i.type}s/${i.id}`} className={s.listItem}>
          <span>
            <span className={s.listTitle}>
              {i.urgent && <span className={s.urgent}>Safety</span>} {i.type === "report" ? "Report: " : "New product: "}
              {i.title}
              {i.product && ` · ${i.product.label}`}
            </span>
            <br />
            <span className={s.listSub}>
              {i.product && (
                <>
                  <span className={s.mono}>{i.product.id}</span>
                  {i.product.exists ? "" : " (no longer in the catalogue)"} ·{" "}
                </>
              )}
              {i.detail} · waiting since {i.createdAt.toLocaleDateString("en-NG", { dateStyle: "medium" })}
            </span>
          </span>
          {i.claimedBy && <span className={s.listSub}>{i.claimedByMe ? "Claimed by you" : "Claimed by another reviewer"}</span>}
        </Link>
      ))}
    </div>
  );
}
