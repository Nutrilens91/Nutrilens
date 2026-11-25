import type { Metadata } from "next";
import Link from "next/link";
import f from "@/components/forms.module.css";
import { SubmitForm } from "@/components/submit-form";
import { Turnstile } from "@/components/turnstile";
import s from "@/components/ui.module.css";
import { requireOnboarded } from "@/server/session";

export const metadata: Metadata = { title: "Add a product", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const ERRORS: Record<string, string> = {
  suspended: "Your account can't submit products at the moment. Contact us if you think this is a mistake.",
  exists: "We already have a product with this barcode.",
  limit: "You've reached today's limit for adding products. Thank you; please try again tomorrow.",
  photos_missing: "Add all three photos: the front, the ingredients and the nutrition table.",
  photo: "One of the photos couldn't be used. Use JPEG or PNG photos under 10 MB, taken close enough to read.",
  barcode: "The barcode isn't valid. Check the numbers.",
  upload: "A photo didn't finish uploading or has expired. Choose it again.",
  captcha: "Please complete the security check and try again.",
};

/** F16: send photos of a product we don't have. */
export default async function SubmitPage({ searchParams }: Props) {
  await requireOnboarded();
  const sp = await searchParams;
  const barcode = typeof sp.barcode === "string" && /^\d{8,14}$/.test(sp.barcode) ? sp.barcode : "";
  const err = typeof sp.e === "string" ? ERRORS[sp.e] : undefined;
  const product = typeof sp.product === "string" && /^[a-zA-Z0-9-]{2,80}$/.test(sp.product) ? sp.product : null;
  return (
    <div className={s.page}>
      <h1 className={s.h1}>Add a product</h1>
      <p className={s.lead}>Two quick steps. A reviewer checks everything, and products usually appear within two days.</p>
      <ol className={s.stack}>
        <li>
          <strong>Photos.</strong> The front, the ingredients list and the nutrition table.
        </li>
        <li>
          <strong>Details.</strong> Type or check every detail on the label: name, brand, pack size, category, ingredients
          (with any allergy advice), &ldquo;may contain&rdquo; and the nutrition values. We check every entry when you send it (for example, sugar
          can&apos;t be more than the carbohydrate) and fill in what we can read from the photos.
        </li>
      </ol>
      {err && (
        <p role="alert" className={f.error}>
          {err} {product && <Link href={`/report?product=${product}`}>Report a problem with it instead</Link>}
        </p>
      )}
      <SubmitForm barcode={barcode}>
        <Turnstile />
      </SubmitForm>
      <Link href="/submissions">My submissions</Link>
    </div>
  );
}
