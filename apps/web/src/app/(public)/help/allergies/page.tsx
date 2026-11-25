import type { Metadata } from "next";
import Link from "next/link";
import { PublicBar } from "@/components/public-bar";
import s from "@/components/ui.module.css";

export const metadata: Metadata = {
  title: "Using NutriLens with a severe allergy",
  description: "What NutriLens checks, what it can't, and how to stay safe when you have a severe food allergy.",
};

/** Severe-allergy FAQ (loophole H18): NutriLens is a helper, not a guarantee. */
export default function AllergyHelpPage() {
  return (
    <main id="main" className={s.page}>
      <PublicBar />
      <h1 className={s.h1}>Using NutriLens with a severe allergy</h1>
      <p className={s.lead}>
        NutriLens helps you spot ingredients you&apos;ve told us to avoid. It is not a guarantee that a product is safe for you.
      </p>

      <section className={s.card}>
        <h2 className={s.cardTitle}>Always read the pack in your hand</h2>
        <p>
          Makers change recipes, and the same barcode can be sold with a different label in another country. Our data may be older
          than the pack on the shelf. If the label and NutriLens disagree, trust the label.
        </p>
      </section>

      <section className={s.card}>
        <h2 className={s.cardTitle}>What NutriLens checks</h2>
        <ul className={s.evidence}>
          <li>Every ingredient, including ones inside brackets, like &ldquo;seasoning (contains fish)&rdquo;.</li>
          <li>Technical names and E-numbers, such as casein and whey for milk, or E1105 for egg.</li>
          <li>Common Nigerian names, such as ede and oporo for crayfish and prawns, and epa and gyada for groundnut.</li>
          <li>
            &ldquo;May contain&rdquo; statements. A match makes the result <strong>Caution</strong>, and we never suggest that product as
            an alternative.
          </li>
          <li>
            Ingredients that are only <em>sometimes</em> made from your allergen, like lecithin (often soy), also give{" "}
            <strong>Caution</strong>.
          </li>
        </ul>
      </section>

      <section className={s.card}>
        <h2 className={s.cardTitle}>What it can&apos;t check</h2>
        <ul className={s.evidence}>
          <li>Cross-contamination in a factory that the label doesn&apos;t mention.</li>
          <li>Mistakes or missing words on the label itself.</li>
          <li>
            Products marked <strong>Open Food Facts</strong> or <strong>Unverified</strong>: their data comes from the community and
            NutriLens hasn&apos;t checked it.
          </li>
          <li>Foods sold without a label, like market items and restaurant meals.</li>
        </ul>
      </section>

      <section className={s.card}>
        <h2 className={s.cardTitle}>If you react</h2>
        <p>
          Follow the emergency plan from your doctor and use your adrenaline auto-injector if you have one. Get to the nearest hospital
          emergency unit straight away.
        </p>
      </section>

      <p className={s.note}>
        NutriLens gives product information, not medical advice. <Link href="/browse">Back to products</Link>
      </p>
    </main>
  );
}
