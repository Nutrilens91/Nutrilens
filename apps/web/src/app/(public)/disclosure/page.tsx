import type { Metadata } from "next";
import Link from "next/link";
import s from "@/components/ui.module.css";
import { isDraft } from "@/lib/legal";
import { LegalPage } from "../legal-page";

export const metadata: Metadata = {
  title: "Partner and affiliate disclosure",
  description: "How NutriLens earns money from partner shops, and why it never changes which products we recommend.",
  robots: isDraft("disclosure") ? { index: false } : undefined,
};

/** DRAFT affiliate disclosure (loophole C3; FCCPA 2018 and advertising rules, for counsel's review). */
export default function DisclosurePage() {
  return (
    <LegalPage id="disclosure">
      <section className={s.card}>
        <h2 className={s.cardTitle}>How we make money</h2>
        <p>
          Some products show a &ldquo;Buy from&rdquo; link to a partner shop. If you buy after following the link, the partner may pay
          [Company legal name] a commission. It costs you nothing extra. [List current partners, or link to a list.]
        </p>
      </section>

      <section className={s.card}>
        <h2 className={s.cardTitle}>What commission never changes</h2>
        <ul className={s.evidence}>
          <li>
            <strong>Scores and results.</strong> A product&apos;s rating comes from its label and your needs only.
          </li>
          <li>
            <strong>Better options.</strong> Alternatives are chosen and ranked by score alone. Partner offers are added only after the
            ranking is decided, and our automated tests check that commission can&apos;t change the order.
          </li>
          <li>
            <strong>Product data.</strong> Partners can&apos;t edit product information or see who you are or what your health needs are.
          </li>
        </ul>
      </section>

      <section className={s.card}>
        <h2 className={s.cardTitle}>Prices and links</h2>
        <ul className={s.evidence}>
          <li>Each price shows the date we last checked it. Offers we haven&apos;t confirmed in 14 days are hidden.</li>
          <li>The partner&apos;s checkout price and terms are final, and your purchase is with the partner.</li>
          <li>
            Partner links go through our own address first, which only ever sends you to the partner&apos;s stored web address. We count clicks
            per offer per day, without recording who clicked.
          </li>
        </ul>
      </section>

      <section className={s.card}>
        <h2 className={s.cardTitle}>Questions</h2>
        <p>
          Write to [support email]. See also our <Link href="/terms">terms</Link> and <Link href="/privacy">privacy policy</Link>.
        </p>
      </section>
    </LegalPage>
  );
}
