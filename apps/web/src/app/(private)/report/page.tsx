import type { Metadata } from "next";
import { notFound } from "next/navigation";
import f from "@/components/forms.module.css";
import { PhotoInput } from "@/components/photo-input";
import s from "@/components/ui.module.css";
import { REPORT_KIND_TEXT } from "@/lib/submission-text";
import { getProduct } from "@/server/catalogue";
import { requireOnboarded } from "@/server/session";

export const metadata: Metadata = { title: "Report a problem", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const ERRORS: Record<string, string> = {
  kind: "Choose what's wrong.",
  details: "Tell us what's wrong in a few words.",
  limit: "You've sent a lot of reports today. Please try again tomorrow.",
  photo: "That photo couldn't be used. Use a JPEG or PNG under 10 MB.",
  upload: "The photo didn't finish uploading or has expired. Choose it again.",
  not_found: "We couldn't find that product.",
};

/** F17: "label differs", "wrong nutrition", "allergen missing" (D1). Goes to the review queue. */
export default async function ReportPage({ searchParams }: Props) {
  await requireOnboarded();
  const sp = await searchParams;
  const id = typeof sp.product === "string" ? sp.product : "";
  const product = id ? await getProduct(id) : null;
  if (!product) notFound();
  const err = typeof sp.e === "string" ? ERRORS[sp.e] : undefined;
  return (
    <div className={s.page}>
      <p className={s.kicker}>
        {product.brand} · {product.name}
      </p>
      <h1 className={s.h1}>Report a problem</h1>
      <p className={s.lead}>A reviewer checks every report. If an allergen is missing, it goes to the front of the queue.</p>
      {err && (
        <p role="alert" className={f.error}>
          {err}
        </p>
      )}
      <form method="post" action="/api/reports" className={f.form}>
        <input type="hidden" name="productId" value={product.id} />
        <fieldset className={f.fieldset}>
          <legend className={f.legend}>What&apos;s wrong?</legend>
          {Object.entries(REPORT_KIND_TEXT).map(([k, label]) => (
            <label key={k} className={f.check} htmlFor={`kind-${k}`}>
              {/* Named by its visible text, not its value (UX audit 2026-11-28). */}
              <input id={`kind-${k}`} type="radio" name="kind" value={k} required aria-labelledby={`kind-${k}-name`} />
              <span className={f.checkText} id={`kind-${k}-name`}>
                {label}
              </span>
            </label>
          ))}
        </fieldset>
        <label className={f.field}>
          Details
          <textarea className={f.input} name="note" rows={4} maxLength={1000} placeholder="e.g. My pack lists milk powder" />
        </label>
        <PhotoInput name="photo" label="Photo of the label (optional)" />
        <button className={s.btn} type="submit">
          Send report
        </button>
      </form>
      <p className={s.note}>Until it&apos;s fixed, trust the label on your pack over NutriLens.</p>
    </div>
  );
}
