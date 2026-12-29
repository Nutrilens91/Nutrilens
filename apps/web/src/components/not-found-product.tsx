import Link from "next/link";
import { SignedInSwitch } from "./signed-in";
import s from "./ui.module.css";

/**
 * "Not found" after a barcode lookup or a barcode search (B5; task list after Retest 4, B4, B5):
 * explain, offer Add this product with the barcode filled in, and search. The miss is recorded
 * for seeding (D8). A barcode taken out of the catalogue (clean-up of 2026-11-26) says so first.
 */
export function NotFoundProduct({ barcode, searchHref, removed = false }: { barcode: string; searchHref: string; removed?: boolean }) {
  return (
    <section className={s.card} aria-labelledby="nf">
      <h2 id="nf" className={s.cardTitle}>
        {removed ? <>NutriLens can&apos;t check this product for you</> : <>We don&apos;t have this product yet</>}
      </h2>
      {/* Never anything that sounds like a pass: an unknown product can be unsafe for some people. */}
      <p className={s.lead}>
        <strong>NutriLens can&apos;t check this product for you, so read the pack before eating it.</strong>
      </p>
      {removed ? (
        <p className={s.lead}>
          Barcode <span className={s.mono}>{barcode}</span> was taken out of NutriLens because its record was missing too much of the label.
          You can add it again with photos of the pack.
        </p>
      ) : (
        <p className={s.lead}>
          Barcode <span className={s.mono}>{barcode}</span> isn&apos;t in NutriLens yet. We&apos;ve noted it so our team can add it.
        </p>
      )}
      <p className={s.lead}>
        Try <Link href={searchHref}>searching by name</Link>, or check the numbers and type them again. You can also{" "}
        <Link href="/scan/label">check it now from a photo of the label</Link>.
      </p>
      {/* The next step for an unknown but valid barcode (fix plan P4-13): add it, barcode filled in. */}
      <Link className={s.btn} href={`/submit?barcode=${barcode}`}>
        Add this product
      </Link>
      <p className={s.note}>
        The barcode is filled in for you. Then three photos: front, ingredients and nutrition table. Our team reviews it, and then it joins
        the NutriLens library for everyone.
        <SignedInSwitch guest={<> You&apos;ll need to sign in.</>} user={null} />
      </p>
    </section>
  );
}
