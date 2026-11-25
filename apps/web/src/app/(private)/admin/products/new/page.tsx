import type { Metadata } from "next";
import { ProductEditor } from "@/components/product-editor";
import s from "@/components/ui.module.css";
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
      <h1 className={s.h1}>New product</h1>
      <p className={s.lead}>Enter everything exactly as printed on the pack. A second reviewer approves new products before they appear.</p>
      <ProductEditor action={saveProduct} categories={categories} initial={barcode ? { barcode } : {}} />
    </div>
  );
}
