import type { Metadata } from "next";
import Link from "next/link";
import f from "@/components/forms.module.css";
import { LabelCheckForm } from "@/components/label-check-form";
import s from "@/components/ui.module.css";
import { config } from "@/server/config";
import { requireOnboarded } from "@/server/session";

export const metadata: Metadata = { title: "Check from a label photo", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const ERRORS: Record<string, string> = {
  photos_missing: "Add a photo of the pack.",
  unreadable: "We couldn't read a name in that photo. Try again closer and in good light, or type the name.",
  upload: "A photo didn't finish uploading or has expired. Choose it again.",
  photo: "One of the photos couldn't be used. Use JPEG or PNG photos under 10 MB, taken close enough to read.",
  limit: "You've reached today's limit for label checks. Please try again tomorrow.",
};

/**
 * Check a product from its label (label-check.ts), step 1. For a pack without a barcode, or one
 * NutriLens doesn't have yet: AI reads the label, the person checks what it read, and the same
 * rules as every other result give the verdict.
 */
export default async function LabelCheckPage({ searchParams }: Props) {
  await requireOnboarded();
  const sp = await searchParams;
  const err = typeof sp.e === "string" ? ERRORS[sp.e] : undefined;
  const reading = config.ocrProvider !== "none";
  return (
    <div className={s.page}>
      <h1 className={s.h1}>Check from a label photo</h1>
      <p className={s.lead}>
        No barcode, or a product NutriLens doesn&apos;t have yet? Photograph the label and we&apos;ll check it against your health needs.
      </p>
      <ol className={s.stack}>
        <li>
          <strong>Photos.</strong> {reading ? "AI reads the ingredients and the nutrition table." : "Reading photos isn't switched on here yet, so you'll type what the label says."}
        </li>
        <li>
          <strong>Check.</strong> You compare what was read with the pack and fix anything wrong. Unclear values are marked.
        </li>
        <li>
          <strong>Result.</strong> NutriLens&apos;s rules check it, exactly as for a scanned product.
        </li>
      </ol>
      {err && (
        <p role="alert" className={f.error}>
          {err}
        </p>
      )}
      {reading ? (
        <>
          <LabelCheckForm />
          <p className={s.note}>
            Photos are read once and then deleted: nothing is kept, and the result isn&apos;t added to your history. Only the photos go to our AI
            provider, never anything about you. Please photograph only the packaging. <Link href="/privacy">Privacy</Link>
          </p>
        </>
      ) : (
        <p>
          <Link className={s.btn} href="/scan/label/check">
            Type the label instead
          </Link>
        </p>
      )}
      <p className={s.note}>
        Has a barcode? <Link href="/scan">Scan it</Link>: a product NutriLens has checked gives a firmer result.
      </p>
    </div>
  );
}
