import Link from "next/link";
import s from "./ui.module.css";

/**
 * Staff shortcuts on a product (pending issues after Retest 4, F2): open it in the editor, or
 * start a pack check (the editor with Verified ticked and the label photos open). Rendered only
 * for staff; the admin pages check the role again.
 */
export function StaffProductLinks({ productId }: { productId: string }) {
  const base = `/admin/products/${encodeURIComponent(productId)}`;
  return (
    <nav aria-label="Staff" className={s.row3}>
      <Link className={s.btnSecondary} href={`${base}#edit`}>
        Edit in admin
      </Link>
      <Link className={s.btnSecondary} href={`${base}?check=1#edit`}>
        Mark as checked against pack
      </Link>
    </nav>
  );
}
