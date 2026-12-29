import type { Metadata } from "next";
import Link from "next/link";
import f from "@/components/forms.module.css";
import { SubmitForm } from "@/components/submit-form";
import c from "@/components/submit.module.css";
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

const STEPS = [
  { title: "Photos", text: "The front, the ingredients list and the nutrition table." },
  { title: "Details", text: "We fill in what we can read from the photos. You check every detail on the label." },
  { title: "Review", text: "A reviewer checks everything. Products usually appear within two days." },
];

/** F16: send photos of a product we don't have. */
export default async function SubmitPage({ searchParams }: Props) {
  await requireOnboarded();
  const sp = await searchParams;
  const barcode = typeof sp.barcode === "string" && /^\d{8,14}$/.test(sp.barcode) ? sp.barcode : "";
  const err = typeof sp.e === "string" ? ERRORS[sp.e] : undefined;
  const product = typeof sp.product === "string" && /^[a-zA-Z0-9-]{2,80}$/.test(sp.product) ? sp.product : null;
  return (
    <div className={s.page}>
      <header className={c.head}>
        <div className={c.headText}>
          <h1 className={s.h1}>Add a product</h1>
          <p className={s.lead}>Can&apos;t find a product? Send us photos of the pack and we&apos;ll add it for everyone.</p>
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
          {err} {product && <Link href={`/report?product=${product}`}>Report a problem with it instead</Link>}
        </p>
      )}
      <div className={s.split}>
        <div className={s.splitMain}>
          <SubmitForm barcode={barcode}>
            <Turnstile />
          </SubmitForm>
        </div>
        <aside className={s.splitAside}>
          <section className={c.aside} aria-labelledby="submit-tips">
            <h2 id="submit-tips" className={c.asideTitle}>
              Photos that read first time
            </h2>
            <ul className={c.tips}>
              <li>Use good light, and tilt the pack until there&apos;s no glare on the text.</li>
              <li>Fill the frame with the label and hold still until the small print is sharp.</li>
              <li>On a round or creased pack, flatten the label or turn it so the whole list is in view.</li>
            </ul>
          </section>
          <section className={c.aside} aria-labelledby="submit-privacy">
            <h2 id="submit-privacy" className={c.asideTitle}>
              Your photos stay private
            </h2>
            <p className={c.asideText}>
              Photos go straight to private storage, are checked and cleaned (location and other hidden data removed) before anyone
              sees them, and are only seen by NutriLens reviewers and an automated text reader. They&apos;re never shown publicly.
              Please photograph only the packaging.
            </p>
          </section>
          <Link href="/submissions">My submissions</Link>
        </aside>
      </div>
    </div>
  );
}
