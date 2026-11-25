import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import f from "@/components/forms.module.css";
import s from "@/components/ui.module.css";
import { REPORT_KIND_TEXT, REPORT_STATUS } from "@/lib/submission-text";
import { getReportForReview } from "@/server/review";
import { requireStaff } from "@/server/session";
import { claimAction, releaseAction, removePhotoAction, resolveReportAction } from "../../../actions";

export const metadata: Metadata = { title: "Review report", robots: { index: false } };

type Props = { params: Promise<{ id: string }> };

/** F17 review: fix the product in the catalogue editor (four-eyes applies), then resolve. */
export default async function ReviewReportPage({ params }: Props) {
  const session = await requireStaff();
  const data = await getReportForReview(session, (await params).id);
  if (!data) notFound();
  const { report: r, photos } = data;
  const now = new Date();
  const mine = r.claimedBy === session.userId && !!r.claimedUntil && r.claimedUntil > now;
  const other = !!r.claimedBy && r.claimedBy !== session.userId && !!r.claimedUntil && r.claimedUntil > now;
  const here = `/admin/queue/reports/${r.id}`;
  const own = r.userId === session.userId;
  return (
    <div className={s.page}>
      <p className={s.kicker}>
        Report · {REPORT_STATUS[r.status]} · {r.createdAt.toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" })}
      </p>
      <h1 className={s.h1}>{REPORT_KIND_TEXT[r.kind]}</h1>
      {r.kind === "allergen_missing" && (
        <p className={s.banner}>Safety report: check the label photo and the product&apos;s ingredients first.</p>
      )}
      <p>
        Product: <Link href={`/admin/products/${r.productId}`}>{r.productId}</Link> (<Link href={`/p/${r.productId}`}>public page</Link>)
      </p>
      {r.note && <blockquote className={s.card}>{r.note}</blockquote>}
      {photos.map((p) =>
        p.moderation === "removed" ? (
          <p key={p.id} className={s.note}>
            Photo removed.
          </p>
        ) : (
          <figure key={p.id} className={s.photo}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/api/photos/${p.id}`} alt="Photo sent with the report" width={p.width} height={p.height} />
            <form action={removePhotoAction.bind(null, p.id, here)}>
              <button className={s.textButton} type="submit">
                Remove (inappropriate)
              </button>
            </form>
          </figure>
        ),
      )}
      {own && <p className={s.banner}>You sent this report, so another reviewer has to close it.</p>}
      {other && <p className={s.banner}>Another reviewer is working on this.</p>}
      {r.status === "open" && !own && !mine && !other && <ActionForm action={claimAction.bind(null, "report", r.id)} submitLabel="Claim to review" />}
      {r.status === "open" && mine && (
        <>
          <p className={s.lead}>
            If the report is right, <Link href={`/admin/products/${r.productId}`}>edit the product</Link> (a second reviewer approves
            safety changes), then mark it resolved.
          </p>
          <ActionForm action={resolveReportAction.bind(null, r.id, "resolved")} submitLabel="Mark resolved">
            <label className={f.field}>
              What changed? (the reporter sees this)
              <input className={f.input} name="note" required minLength={3} maxLength={500} />
            </label>
          </ActionForm>
          <ActionForm action={resolveReportAction.bind(null, r.id, "dismissed")} submitLabel="Dismiss: no change needed" secondary>
            <label className={f.field}>
              Why? (the reporter sees this)
              <input className={f.input} name="note" required minLength={3} maxLength={500} />
            </label>
          </ActionForm>
          <form action={releaseAction.bind(null, "report", r.id)}>
            <button className={s.textButton} type="submit">
              Release without deciding
            </button>
          </form>
        </>
      )}
      {r.resolution && <p className={s.note}>Resolution: {r.resolution}</p>}
    </div>
  );
}
