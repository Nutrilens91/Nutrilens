import Link from "next/link";
import { SignedInSwitch } from "./signed-in";
import s from "./ui.module.css";

/** "Not found" after a barcode lookup (B5): explain, offer search; the miss is recorded for seeding (D8). */
export function NotFoundProduct({ barcode, searchHref }: { barcode: string; searchHref: string }) {
  return (
    <section className={s.card} aria-labelledby="nf">
      <h2 id="nf" className={s.cardTitle}>
        We don&apos;t have this product yet
      </h2>
      <p className={s.lead}>
        Barcode <span className={s.mono}>{barcode}</span> isn&apos;t in NutriLens or Open Food Facts. We&apos;ve noted it so our team can add it.
      </p>
      <p className={s.lead}>
        Try <Link href={searchHref}>searching by name</Link>, or check the numbers and type them again.
      </p>
      {/* The next step for an unknown but valid barcode (fix plan P4-13): add it, barcode filled in. */}
      <Link className={s.btn} href={`/submit?barcode=${barcode}`}>
        Add this product
      </Link>
      <p className={s.note}>
        The barcode is filled in for you. Then three photos: front, ingredients and nutrition table.
        <SignedInSwitch guest={<> You&apos;ll need to sign in.</>} user={null} />
      </p>
    </section>
  );
}
