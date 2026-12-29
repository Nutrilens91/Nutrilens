import type { Metadata } from "next";
import Link from "next/link";
import e from "@/components/editor.module.css";
import { ProductEditor } from "@/components/product-editor";
import s from "@/components/ui.module.css";
import { EDITOR_SECTIONS } from "@/lib/editor-sections";
import { listCategories } from "@/server/catalogue";
import { requireStaff } from "@/server/session";
import { saveProduct } from "../../actions";

export const metadata: Metadata = { title: "New product", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** `?barcode=` (from the dashboard's most-scanned misses) prefills the barcode; digits only. */
export default async function NewProductPage({ searchParams }: Props) {
  await requireStaff();
  const sp = await searchParams;
  const barcode = typeof sp.barcode === "string" && /^\d{6,14}$/.test(sp.barcode) ? sp.barcode : null;
  const categories = await listCategories();
  return (
    <div className={s.page}>
      <Link href="/admin/products" className={e.back}>
        ← Products
      </Link>
      <div className={e.headText}>
        <h1 className={s.h1}>New product</h1>
        <p className={s.lead}>Enter everything exactly as printed on the pack. A second reviewer approves new products before they appear.</p>
      </div>
      <div className={s.split}>
        <div className={s.splitMain}>
          <ProductEditor action={saveProduct} categories={categories} initial={barcode ? { barcode } : {}} standalone />
        </div>
        <aside className={e.side}>
          <nav className={`${e.sideCard} ${e.jumpCard}`} aria-labelledby="pe-sections">
            <h2 id="pe-sections" className={e.sideTitle}>
              Sections
            </h2>
            <ol className={e.jump}>
              {EDITOR_SECTIONS.map(({ id, title }) => (
                <li key={id}>
                  <a href={`#${id}`}>{title}</a>
                </li>
              ))}
            </ol>
          </nav>
          <section className={e.sideCard} aria-labelledby="pe-rules">
            <h2 id="pe-rules" className={e.sideTitle}>
              Entering a label
            </h2>
            <ul className={e.rules}>
              <li>Type what the pack says, in the pack&apos;s own units. Don&apos;t convert or round.</li>
              <li>Leave a value blank when it isn&apos;t printed. A blank is not the same as 0.</li>
              <li>Copy the ingredients in order, with their brackets and any allergy advice.</li>
            </ul>
          </section>
        </aside>
      </div>
    </div>
  );
}
