import type { Metadata } from "next";
import Link from "next/link";
import s from "@/components/ui.module.css";
import { isDraft } from "@/lib/legal";
import { LegalPage } from "../legal-page";

export const metadata: Metadata = {
  title: "Terms of use",
  description: "The rules for using NutriLens: product information, not medical advice.",
  robots: isDraft("terms") ? { index: false } : undefined,
};

/** DRAFT terms of use for counsel's review (FCCPA 2018, ODbL attribution, acceptable use). */
export default function TermsPage() {
  return (
    <LegalPage id="terms">
      <section className={s.card}>
        <h2 className={s.cardTitle}>About these terms</h2>
        <p>
          These terms are an agreement between you and [Company legal name], [registered address] (&ldquo;NutriLens&rdquo;, &ldquo;we&rdquo;). By
          creating an account or using NutriLens as a guest you accept them. They are governed by the laws of the Federal Republic of
          Nigeria. [Confirm governing law, venue and dispute process.]
        </p>
      </section>

      <section className={s.card}>
        <h2 className={s.cardTitle}>Product information, not medical advice</h2>
        <ul className={s.evidence}>
          <li>NutriLens compares a product&apos;s label with the needs you tell us about. It does not diagnose, treat or prevent any condition.</li>
          <li>
            Our data can be wrong or out of date, and makers change recipes. <strong>Always read the pack in your hand.</strong> If you have a
            severe allergy, read <Link href="/help/allergies">Using NutriLens with a severe allergy</Link>.
          </li>
          <li>Ask a doctor or registered dietitian about your diet. In an emergency, get medical help immediately.</li>
          <li>[Counsel: limitation of liability wording compatible with the FCCPA 2018 and consumer-protection rules.]</li>
        </ul>
      </section>

      <section className={s.card}>
        <h2 className={s.cardTitle}>Your account</h2>
        <ul className={s.evidence}>
          <li>You must be 18 or over.</li>
          <li>Keep your password and sign-in codes to yourself. Tell us at [support email] if you think someone else used your account.</li>
          <li>You can delete your account at any time from your profile.</li>
        </ul>
      </section>

      <section className={s.card}>
        <h2 className={s.cardTitle}>Products and photos you send</h2>
        <ul className={s.evidence}>
          <li>Send only photos of product packaging that you took or may share. No people, no personal documents.</li>
          <li>
            You give us a [non-exclusive, royalty-free, worldwide] licence to use the photos and details to build and check the catalogue.
            [Counsel: confirm scope and whether submissions may be shared under an open licence.]
          </li>
          <li>Reviewers check every submission and may correct, reject or remove it. Repeated misuse can stop you from submitting.</li>
        </ul>
      </section>

      <section className={s.card}>
        <h2 className={s.cardTitle}>Fair use</h2>
        <ul className={s.evidence}>
          <li>Don&apos;t scrape, copy in bulk or resell the catalogue, and don&apos;t try to get around rate limits or security checks.</li>
          <li>Don&apos;t send false reports or submissions, including to harm a competitor&apos;s product.</li>
          <li>Security researchers: please report issues to [security contact] instead of testing on other people&apos;s accounts.</li>
        </ul>
      </section>

      <section className={s.card}>
        <h2 className={s.cardTitle}>Data from Open Food Facts</h2>
        <p>
          Some product information comes from Open Food Facts (openfoodfacts.org), available under the Open Database Licence (ODbL). Those
          products are labelled &ldquo;Open Food Facts&rdquo; and are not checked by NutriLens. [Counsel: confirm ODbL share-alike obligations for
          the verified catalogue.]
        </p>
      </section>

      <section className={s.card}>
        <h2 className={s.cardTitle}>Partner shops and prices</h2>
        <p>
          Some products link to partner shops, and we may earn a commission. Prices are shown with the date we last checked them; the
          partner&apos;s checkout price is final, and your purchase is with the partner, not with us. See the{" "}
          <Link href="/disclosure">partner disclosure</Link>.
        </p>
      </section>

      <section className={s.card}>
        <h2 className={s.cardTitle}>Changes and contact</h2>
        <p>
          We will tell you in the app before important changes take effect. Questions: [support email]. Privacy questions: see the{" "}
          <Link href="/privacy">privacy policy</Link>.
        </p>
      </section>
    </LegalPage>
  );
}
