import type { Metadata } from "next";
import Link from "next/link";
import { PublicBar } from "@/components/public-bar";
import { SearchForm } from "@/components/search-form";
import { SearchResults } from "@/components/search-results";
import s from "@/components/ui.module.css";
import { estimatesFor } from "@/server/estimates";
import { getActiveRules } from "@/server/rules-store";
import type { CatalogueProduct } from "@/lib/catalogue-types";
import { listCategories, searchProducts } from "@/server/catalogue";
import type { BarcodeSearch } from "@/server/catalogue";
import { clientIp, rateLimit } from "@/server/ops";

export const metadata: Metadata = { title: "Browse products" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Guest mode (F5) search: general ratings only, no account needed. Never reads the session (W2). */
export default async function BrowsePage({ searchParams }: Props) {
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.slice(0, 80) : "";
  const category = typeof sp.category === "string" ? sp.category : "";
  const foreign = sp.foreign === "1";
  const [categories, rules] = await Promise.all([listCategories({ withProducts: true }),getActiveRules()]);
  let results: CatalogueProduct[] = [];
  let fuzzy = false;
  let failed = false;
  let foreignHidden = 0;
  let barcode: BarcodeSearch | undefined;
  let related: { categoryId: string; categoryName: string } | undefined;
  // A full barcode we don't have is looked up outside as a scan is, with the scan's rate limit (B4).
  const lookupOutside = async () => rateLimit(`lookup:${await clientIp()}`, 120, 60);
  try {
    ({ products: results, fuzzy, foreignHidden = 0, barcode, related } = await searchProducts(q, category || undefined, 20, { includeForeign: foreign, lookupOutside, related: true }));
  } catch {
    failed = true;
  }
  const estimates = await estimatesFor(results, undefined, rules).catch(() => undefined);
  return (
    <main id="main" className={s.page}>
      <PublicBar />
      <div className={s.pageHead}>
        <h1 className={s.h1}>Browse products</h1>
        <Link className={s.btnSecondary} href="/browse/scan">
          Scan a barcode
        </Link>
      </div>
      <p className={s.banner}>
        Guest mode: you&apos;ll see general ratings only. <Link href="/sign-up">Create an account</Link> to check products against your
        health needs. Products you view are remembered on this device and added to your account when you sign up.
      </p>
      <SearchForm q={q} category={category} foreign={foreign} categories={categories.filter((c) => c.id !== "uncategorised")} />
      <SearchResults
        q={q}
        category={category}
        results={results}
        fuzzy={fuzzy}
        failed={failed}
        mode="guest"
        rules={rules}
        estimates={estimates}
        scanHref="/browse/scan"
        foreign={foreign}
        foreignHidden={foreignHidden}
        basePath="/browse"
        barcode={barcode}
        related={related}
      />
    </main>
  );
}
