import Link from "next/link";
import s from "@/components/ui.module.css";

export default function NotFound() {
  return (
    <main id="main" className={s.pageNarrow}>
      <h1 className={s.h1}>Not found</h1>
      <p className={s.lead}>We couldn&apos;t find that page or product.</p>
      <Link className={s.btnSecondary} href="/">
        Go to the start
      </Link>
    </main>
  );
}
