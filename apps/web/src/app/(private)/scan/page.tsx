import type { Metadata } from "next";
import Link from "next/link";
import { barcodeProblemText, type BarcodeProblem } from "@nutrilens/rules";
import f from "@/components/forms.module.css";
import { LabelCheckForm } from "@/components/label-check-form";
import { NotFoundProduct as NotFound } from "@/components/not-found-product";
import { Scanner } from "@/components/scanner";
import { UnlistedEstimate } from "@/components/estimate";
import { getMyNeeds } from "@/server/dal";
import { unlistedByName } from "@/server/estimates";
import { researchOn, researchProduct } from "@/server/product-research";
import { getActiveRules } from "@/server/rules-store";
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
  const session = await requireOnboarded();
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
      <p className={s.lead}>Scan the barcode, take a photo of the pack, or type the product&apos;s name. Every product gets a rating for your profile, even one we don&apos;t have yet.</p>
      {missing && (
        <>
          {researchOn() && (
            <UnlistedEstimate
              name={null}
              first={await unlistedByName(null)}
              research={researchProduct(session.userId, { name: null, barcode: missing })}
              needs={await getMyNeeds(session)}
              rules={await getActiveRules()}
            />
          )}
          <form method="get" action="/check" className={f.field}>
            <input type="hidden" name="barcode" value={missing} />
            <label htmlFor="missing-name">What does the pack say it is?</label>
            <input id="missing-name" className={f.input} name="name" minLength={2} maxLength={80} required placeholder="For example: Golden Penny semovita" autoComplete="off" />
            <button type="submit" className={s.btnSecondary}>
              Get a rating by name
            </button>
          </form>
        </>
      )}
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
      {/* The adviser switched off: the same page is the pack check alone, by the fixed rules (2026-12-29). */}
      {missing && !askOn() && (
        <section className={s.card} aria-labelledby="ask-pack">
          <h2 id="ask-pack" className={s.cardTitle}>
            Check this pack for what you avoid
          </h2>
          <p className={s.lead}>
            NutriLens doesn&apos;t have this product. Type what the pack says, and NutriLens checks those words against your allergies and the
            ingredients you avoid.
          </p>
          <Link className={s.btn} href="/ask?unlisted=1" prefetch={false}>
            Type what the pack says
          </Link>
          <p className={s.note}>Checked by fixed rules. No AI is used.</p>
        </section>
      )}
      {/* Always in view (owner's decision, 2026-12-29): a product the library doesn't hold can be sent in for review. */}
      {missing && <NotFound barcode={missing} searchHref="/search" removed={await barcodeRemoved(missing)} />}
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
      <Scanner mode="user" readsPhotos={reading} />
      <p className={s.note}>
        Barcodes are read on your phone and only the number is sent.
        {reading ? " A photo without a barcode is sent to our AI provider to read the product's name, then deleted: photograph only the pack." : ""}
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
            {" "}
            or <Link href="/ask?unlisted=1">{askOn() ? "ask the adviser about the pack" : "type what the pack says to check it for what you avoid"}</Link>
          </p>
        ))}
    </div>
  );
}
