import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import f from "@/components/forms.module.css";
import { LabelFieldsForm } from "@/components/label-fields-form";
import s from "@/components/ui.module.css";
import { SLOT_TEXT, SUBMISSION_STATUS } from "@/lib/submission-text";
import { listCategories } from "@/server/catalogue";
import { getSubmissionForReview } from "@/server/review";
import { requireStaff } from "@/server/session";
import {
  approveSubmissionAction,
  claimAction,
  duplicateAction,
  fixAction,
  rejectSubmissionAction,
  releaseAction,
  removePhotoAction,
  suspendAction,
} from "../../../actions";

export const metadata: Metadata = { title: "Review submission", robots: { index: false } };

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * Review one submission (A1): photos beside the fields, flags, duplicate candidates, the
 * submitter's record. Claim first (S4). Approve creates the product for a second reviewer.
 */
export default async function ReviewSubmissionPage({ params }: Props) {
  const session = await requireStaff();
  const data = await getSubmissionForReview(session, (await params).id);
  if (!data) notFound();
  const { submission: sub, photos, submitter } = data;
  const now = new Date();
  const claimedByMe = sub.claimedBy === session.userId && !!sub.claimedUntil && sub.claimedUntil > now;
  const claimedByOther = !!sub.claimedBy && sub.claimedBy !== session.userId && !!sub.claimedUntil && sub.claimedUntil > now;
  const own = sub.userId === session.userId;
  const reviewable = sub.status === "submitted" && !own;
  const categories = await listCategories();
  const here = `/admin/queue/submissions/${sub.id}`;

  return (
    <div className={s.pageWide}>
      <p className={s.kicker}>
        Submission {sub.id.slice(0, 8)} · {SUBMISSION_STATUS[sub.status]!.label} · revision {sub.revision}
        {sub.barcode ? ` · barcode ${sub.barcode}` : " · no barcode"}
      </p>
      <h1 className={s.h1}>{sub.fields.name || "Unnamed product"}</h1>

      <div className={s.grid2}>
        <div className={s.card}>
          <p className={s.note}>Submitter</p>
          <p className={s.cardTitle}>{submitter.email ?? submitter.phone ?? "Unknown"}</p>
          <p className={s.note}>
            {submitter.approved} approved · {submitter.rejected} rejected · {submitter.total} sent{submitter.suspended ? " · suspended" : ""}
          </p>
          {session.role === "admin" && !own && (
            <form action={suspendAction.bind(null, submitter.id, !submitter.suspended, here)}>
              <button className={s.textButton} type="submit">
                {submitter.suspended ? "Allow submitting again" : "Stop this account submitting"}
              </button>
            </form>
          )}
        </div>
        <div className={s.card}>
          <p className={s.note}>Possible duplicates (D6)</p>
          {sub.duplicateCandidates.length === 0 && <p>None found.</p>}
          {sub.duplicateCandidates.map((d) => (
            <p key={d.productId + d.name}>
              {d.productId ? <Link href={`/admin/products/${d.productId}`}>{d.name}</Link> : d.name} {d.brand && `(${d.brand})`} · {d.reason}
            </p>
          ))}
        </div>
      </div>

      {own && <p className={s.banner}>You sent this product, so another reviewer has to review it (conflict of interest).</p>}
      {claimedByOther && <p className={s.banner}>Another reviewer is working on this until {sub.claimedUntil!.toLocaleTimeString("en-NG")}.</p>}
      {reviewable && !claimedByMe && !claimedByOther && (
        <ActionForm action={claimAction.bind(null, "submission", sub.id)} submitLabel="Claim to review" />
      )}

      <div className={s.reviewGrid}>
        <section className={`${s.stack} ${s.stickyPhotos}`} aria-labelledby="photos">
          <h2 id="photos" className={s.cardTitle}>
            Photos
          </h2>
          {photos.map((p) => (
            <figure key={p.id} className={s.photo}>
              {p.moderation === "removed" ? (
                <p className={s.note}>{SLOT_TEXT[p.slot]} photo removed by a reviewer.</p>
              ) : (
                <>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`/api/photos/${p.id}`} alt={`${SLOT_TEXT[p.slot]} photo`} width={p.width} height={p.height} />
                  <figcaption className={s.row3}>
                    <span className={s.note}>{SLOT_TEXT[p.slot]}</span>
                    <form action={removePhotoAction.bind(null, p.id, here)}>
                      <button className={s.textButton} type="submit">
                        Remove (inappropriate)
                      </button>
                    </form>
                  </figcaption>
                </>
              )}
            </figure>
          ))}
        </section>

        <section className={s.stack} aria-labelledby="fields">
          <h2 id="fields" className={s.cardTitle}>
            Fields (correct them against the photos)
          </h2>
          {claimedByMe && reviewable ? (
            <>
              <LabelFieldsForm
                action={approveSubmissionAction.bind(null, sub.id, sub.revision)}
                initial={sub.fields}
                flags={sub.flags}
                categories={categories}
                hidden={{}}
                submitLabel="Approve: create the product (a second reviewer confirms)"
              />
              <section className={s.card}>
                <h3 className={s.cardTitle}>Ask the submitter for a fix</h3>
                <ActionForm action={fixAction.bind(null, sub.id, sub.revision)} submitLabel="Request a fix" secondary>
                  <label className={f.field}>
                    What should they change? (they see this)
                    <input className={f.input} name="message" required minLength={5} maxLength={500} placeholder="e.g. The nutrition photo is blurred; please retake it." />
                  </label>
                </ActionForm>
              </section>
              <section className={s.card}>
                <h3 className={s.cardTitle}>We already have it</h3>
                <ActionForm action={duplicateAction.bind(null, sub.id, sub.revision)} submitLabel="Mark as duplicate" secondary>
                  <label className={f.field}>
                    Existing product id
                    <input className={f.input} name="productId" required pattern="[a-zA-Z0-9-]{2,80}" defaultValue={sub.duplicateCandidates.find((d) => d.productId)?.productId ?? ""} />
                  </label>
                </ActionForm>
              </section>
              <section className={s.card}>
                <h3 className={s.cardTitle}>Reject</h3>
                <ActionForm action={rejectSubmissionAction.bind(null, sub.id, sub.revision)} submitLabel="Reject" secondary>
                  <label className={f.field}>
                    Reason (the submitter sees it)
                    <input className={f.input} name="reason" required minLength={5} maxLength={500} />
                  </label>
                </ActionForm>
              </section>
              <form action={releaseAction.bind(null, "submission", sub.id)}>
                <button className={s.textButton} type="submit">
                  Release without deciding
                </button>
              </form>
            </>
          ) : (
            <dl className={s.rows}>
              {Object.entries(sub.fields).map(([k, v]) => (
                <div key={k} className={s.row}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          )}
          {sub.reviewerMessage && <p className={s.note}>Message to submitter: {sub.reviewerMessage}</p>}
          {sub.productId && (
            <p>
              Product: <Link href={`/admin/products/${sub.productId}`}>{sub.productId}</Link>
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
