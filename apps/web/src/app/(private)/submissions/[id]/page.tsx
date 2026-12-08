import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/auto-refresh";
import f from "@/components/forms.module.css";
import { LabelFieldsForm } from "@/components/label-fields-form";
import { PhotoInput } from "@/components/photo-input";
import { Pill } from "@/components/product-panels";
import s from "@/components/ui.module.css";
import { productLabel } from "@/lib/admin-text";
import { SLOT_TEXT, SUBMISSION_STATUS } from "@/lib/submission-text";
import { listCategories } from "@/server/catalogue";
import { productNames } from "@/server/product-names";
import { requireOnboarded } from "@/server/session";
import { getMySubmission } from "@/server/submissions";
import { confirm } from "../actions";

export const metadata: Metadata = { title: "Submission", robots: { index: false } };

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const MESSAGES: Record<string, string> = {
  sent: "Sent for review. Thank you!",
  photo_replaced: "Photo replaced.",
};

/**
 * One submission, for its submitter only (someone else's id is a 404). While pending, the
 * product is "unverified and not scored for you" (D3): no result is shown.
 */
export default async function SubmissionPage({ params, searchParams }: Props) {
  const session = await requireOnboarded();
  const data = await getMySubmission(session, (await params).id);
  if (!data) notFound();
  const sp = await searchParams;
  const { submission: sub, photos } = data;
  const st = SUBMISSION_STATUS[sub.status]!;
  const editable = sub.status === "needs_check" || sub.status === "needs_fix";
  const categories = editable ? await listCategories() : [];
  const m = typeof sp.m === "string" ? MESSAGES[sp.m] : undefined;
  // The product by name, not its id (audit 2026-11-28, item 4).
  const product = sub.productId ? (await productNames([sub.productId])).get(sub.productId) : undefined;

  return (
    <div className={s.page}>
      {sub.status === "processing" && <AutoRefresh />}
      <p className={s.kicker}>
        Sent {sub.createdAt.toLocaleDateString("en-NG", { dateStyle: "medium" })}
        {sub.barcode ? ` · barcode ${sub.barcode}` : ""}
      </p>
      <h1 className={s.h1}>{sub.fields.name || "New product"}</h1>
      <p>
        <Pill tone={st.tone}>{st.label}</Pill>
      </p>
      {m && (
        <p role="status" className={f.success}>
          {m}
        </p>
      )}
      {sp.e === "photo" && (
        <p role="alert" className={f.error}>
          That photo couldn&apos;t be used: it may not have finished uploading. Use a JPEG or PNG under 10 MB, close enough to read.
        </p>
      )}
      <p className={s.lead}>{st.text}</p>
      {sub.reviewerMessage && (sub.status === "needs_fix" || sub.status === "rejected") && (
        <div className={s.banner} role="note">
          <p>
            <strong>From the reviewer:</strong> {sub.reviewerMessage}
          </p>
        </div>
      )}
      {sub.status !== "approved" && (
        <p className={s.note}>Not checked by NutriLens yet, so it isn&apos;t scored for you. Use the pack&apos;s own label for now.</p>
      )}
      {sub.status === "approved" && sub.productId && (
        <p>
          Once it&apos;s live you&apos;ll find it at{" "}
          <Link href={`/p/${encodeURIComponent(sub.productId)}`}>{product ? productLabel(sub.productId, product) : "its product page"}</Link>.
        </p>
      )}
      {sub.status === "duplicate" && sub.productId && (
        <p>
          It&apos;s in NutriLens as{" "}
          {product ? <Link href={`/p/${encodeURIComponent(sub.productId)}`}>{productLabel(sub.productId, product)}</Link> : <span className={s.mono}>{sub.productId}</span>}.
        </p>
      )}

      <section className={s.stack} aria-labelledby="photos">
        <h2 id="photos" className={s.cardTitle}>
          Your photos
        </h2>
        <div className={s.photos}>
          {photos.map((p) => (
            <figure key={p.id} className={s.photo}>
              {/* Private photo served through an access check; plain <img> on purpose (no image optimiser cache). */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/api/photos/${p.id}`} alt={`${SLOT_TEXT[p.slot]} photo`} width={p.width} height={p.height} />
              <figcaption className={s.note}>{SLOT_TEXT[p.slot]}</figcaption>
              {editable && (
                <form method="post" action={`/api/submissions/${sub.id}/photo`} className={f.form}>
                  <input type="hidden" name="slot" value={p.slot} />
                  <PhotoInput name="photo" label="Replace" required />
                  <button className={s.btnSecondary} type="submit">
                    Upload new {SLOT_TEXT[p.slot]!.toLowerCase()} photo
                  </button>
                </form>
              )}
            </figure>
          ))}
        </div>
      </section>

      {editable && (
        <section className={s.card} aria-labelledby="check">
          <h2 id="check" className={s.cardTitle}>
            {sub.status === "needs_fix" ? "Update and send again" : "Check what we read"}
          </h2>
          {!Object.keys(sub.fields).length && (
            <p className={s.lead}>We couldn&apos;t read the label automatically, so please type what&apos;s printed.</p>
          )}
          <LabelFieldsForm
            action={confirm.bind(null, sub.id, sub.revision)}
            initial={sub.fields}
            flags={sub.flags}
            categories={categories}
            hidden={{}}
            submitLabel={sub.status === "needs_fix" ? "Send again" : "Looks right, send it"}
            allowNotSure
          />
        </section>
      )}

      {["processing", "needs_check", "submitted", "needs_fix"].includes(sub.status) && (
        <form method="post" action={`/api/submissions/${sub.id}/withdraw`}>
          <button type="submit" className={s.textButton}>
            Withdraw this submission
          </button>
        </form>
      )}
      <Link href="/submissions">All my submissions</Link>
    </div>
  );
}
