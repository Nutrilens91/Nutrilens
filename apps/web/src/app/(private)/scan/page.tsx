import type { Metadata } from "next";
import Link from "next/link";
import { barcodeProblemText, type BarcodeProblem } from "@nutrilens/rules";
import f from "@/components/forms.module.css";
import { LabelCheckForm } from "@/components/label-check-form";
import { NotFoundProduct as NotFound } from "@/components/not-found-product";
import { Scanner } from "@/components/scanner";
import s from "@/components/ui.module.css";
import { redirect } from "next/navigation";
import { askOn } from "@/server/ask";
import { barcodeRemoved } from "@/server/catalogue";
import { config } from "@/server/config";
import { getSession, requireOnboarded } from "@/server/session";

export const metadata: Metadata = { title: "Scan a product", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const PROBLEMS = new Set<BarcodeProblem>(["empty", "not_digits", "length", "check_digit"]);

export default async function ScanPage({ searchParams }: Props) {
  const sp = await searchParams;
  // A stale session cookie sent a guest here from /browse/scan (proxy.ts): back to guest scan.
  if (!(await getSession())) redirect("/browse/scan?guest=1");
  await requireOnboarded();
  const missing = typeof sp.missing === "string" && /^\d{8,14}$/.test(sp.missing) ? sp.missing : null;
  const problem = typeof sp.e === "string" && PROBLEMS.has(sp.e as BarcodeProblem) ? (sp.e as BarcodeProblem) : null;
  // Reading a label from photos is switched on: a product NutriLens doesn't have is checked from
  // its label on this same screen, instead of ending at "we don't have it".
  const reading = config.ocrProvider !== "none";
  const privacy = (
    <p className={s.note}>
      Photos are read once and then deleted: nothing is kept. Only the photos go to our AI provider, never anything about you. Please
      photograph only the packaging. <Link href="/privacy">Privacy</Link>
    </p>
  );

  return (
    <div className={s.page}>
      <h1 className={s.h1}>Scan a product</h1>
      <p className={s.lead}>Any side of the pack works: the barcode, or a photo of the ingredients and the nutrition table.</p>
      {missing && reading && (
        <section className={s.card} aria-labelledby="label-step">
          <h2 id="label-step" className={s.cardTitle}>
            Not in our catalogue yet. The label is enough
          </h2>
          <p className={s.lead}>
            Photograph the label and you get your answer now. We&apos;ve noted barcode <span className={s.mono}>{missing}</span> so our team
            can add the product.
          </p>
          <LabelCheckForm barcode={missing} />
          {privacy}
        </section>
      )}
      {/* Not in the catalogue is not the end: the adviser says what to look for on this pack, and
          answers from what the shopper types off it (owner's decision, 2026-12-26). */}
      {missing && askOn() && (
        <section className={s.card} aria-labelledby="ask-pack">
          <h2 id="ask-pack" className={s.cardTitle}>
            Get advice for this pack anyway
          </h2>
          <p className={s.lead}>
            NutriLens doesn&apos;t have this product, but the adviser can tell you what to avoid and what to read on the pack for your health needs.
            Type what the pack says and it advises from that.
          </p>
          <Link className={s.btn} href="/ask?unlisted=1" prefetch={false}>
            Ask about this pack
          </Link>
          <p className={s.note}>Written by AI from your profile, once you have turned AI advice on. Your allergies are checked by fixed rules, never by AI.</p>
        </section>
      )}
      {missing &&
        (reading ? (
          <details className={s.card}>
            <summary>Other ways to find this product</summary>
            <NotFound barcode={missing} searchHref="/search" removed={await barcodeRemoved(missing)} />
          </details>
        ) : (
          <NotFound barcode={missing} searchHref="/search" removed={await barcodeRemoved(missing)} />
        ))}
      {problem && (
        <p role="alert" className={f.error}>
          {barcodeProblemText(problem)}
        </p>
      )}
      {sp.e === "rate" && (
        <p role="alert" className={f.error}>
          Too many lookups in a short time. Wait a minute and try again.
        </p>
      )}
      <Scanner mode="user" />
      <p className={s.note}>
        The camera picture stays on your phone; only the barcode number is sent. <Link href="/search">Search by name instead</Link>
      </p>
      {!missing &&
        (reading ? (
          <details className={s.card}>
            <summary>No barcode? Use the label</summary>
            <p className={s.note}>Photograph the ingredients and the nutrition table. NutriLens reads them and checks the product for you.</p>
            <LabelCheckForm />
            {privacy}
          </details>
        ) : (
          <p className={s.note}>
            No barcode, or not found? <Link href="/scan/label">Check it from the label</Link>
            {askOn() && (
              <>
                {" "}
                or <Link href="/ask?unlisted=1">ask the adviser about the pack</Link>
              </>
            )}
          </p>
        ))}
    </div>
  );
}
