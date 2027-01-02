import type { Metadata } from "next";
import Link from "next/link";
import f from "@/components/forms.module.css";
import { LabelCheckForm } from "@/components/label-check-form";
import c from "@/components/submit.module.css";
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

const STEPS = [
  { title: "Photos", text: "The ingredients list and the nutrition table." },
  { title: "Check", text: "You confirm any value the AI wasn't sure of." },
  { title: "Result", text: "The same rules as a scanned product, for your health needs." },
];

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
      <header className={c.head}>
        <div className={c.headText}>
          <h1 className={s.h1}>Check from a label photo</h1>
          <p className={s.lead}>
            No barcode, or a product NutriLens doesn&apos;t have yet? Photograph the label and we&apos;ll check it against your health needs.
          </p>
        </div>
        <ol className={c.stepper} aria-label="Steps">
          {STEPS.map((step, i) => (
            <li key={step.title} className={i === 0 ? c.stepNow : c.step} aria-current={i === 0 ? "step" : undefined}>
              <span className={c.stepTop}>
                <span className={c.stepNum} aria-hidden="true">
                  {i + 1}
                </span>
                <span>
                  <span className="visually-hidden">Step {i + 1}: </span>
                  {step.title}
                </span>
              </span>
              <span className={c.stepSub}>{step.text}</span>
            </li>
          ))}
        </ol>
      </header>
      {err && (
        <p role="alert" className={f.error}>
          {err}
        </p>
      )}
      <div className={s.split}>
        <div className={s.splitMain}>
          <section className={c.panel} aria-labelledby="label-photos">
            <h2 id="label-photos" className={c.panelTitle}>
              Photos of the label
            </h2>
            {reading ? (
              <LabelCheckForm />
            ) : (
              <>
                <p className={c.panelLead}>Reading photos isn&apos;t switched on here yet, so you type what the label says.</p>
                <p>
                  <Link className={s.btn} href="/scan/label/check">
                    Type the label instead
                  </Link>
                </p>
              </>
            )}
          </section>
        </div>
        <aside className={s.splitAside}>
          {reading && (
            <>
              <section className={c.aside} aria-labelledby="label-tips">
                <h2 id="label-tips" className={c.asideTitle}>
                  Photos that read first time
                </h2>
                <ul className={c.tips}>
                  <li>Use good light, and tilt the pack until there&apos;s no glare on the text.</li>
                  <li>Fill the frame with the label and hold still until the small print is sharp.</li>
                  <li>On a round or creased pack, flatten the label or turn it so the whole list is in view.</li>
                </ul>
              </section>
              <section className={c.aside} aria-labelledby="label-privacy">
                <h2 id="label-privacy" className={c.asideTitle}>
                  Nothing is kept
                </h2>
                <p className={c.asideText}>
                  Photos are read once and then deleted, and the result isn&apos;t added to your history. Only the photos go to our AI
                  provider, never anything about you. Please photograph only the packaging. <Link href="/privacy">Privacy</Link>
                </p>
              </section>
            </>
          )}
          <p className={s.note}>
            Has a barcode? <Link href="/scan">Scan it</Link>: a product NutriLens has checked gives a firmer result.
          </p>
        </aside>
      </div>
    </div>
  );
}
