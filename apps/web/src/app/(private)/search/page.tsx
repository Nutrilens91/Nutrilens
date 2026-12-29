import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { SearchForm } from "@/components/search-form";
import { SearchResults } from "@/components/search-results";
import s from "@/components/ui.module.css";
import { estimatesFor } from "@/server/estimates";
import { getActiveRules } from "@/server/rules-store";
import type { CatalogueProduct } from "@/lib/catalogue-types";
import { getMyNeeds, listCategories, searchProducts } from "@/server/dal";
import type { BarcodeSearch } from "@/server/catalogue";
import { clientIp, rateLimit } from "@/server/ops";
import { getSession, requireOnboarded } from "@/server/session";

export const metadata: Metadata = { title: "Search", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function SearchPage({ searchParams }: Props) {
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.slice(0, 80) : "";
  const category = typeof sp.category === "string" ? sp.category : "";
  const foreign = sp.foreign === "1";
  // Sent here from /browse with a session cookie that turned out to be stale: back to guest search.
  if (!(await getSession())) {
    const back = new URLSearchParams({ ...(q ? { q } : {}), ...(category ? { category } : {}), ...(foreign ? { foreign: "1" } : {}), guest: "1" });
    redirect(`/browse?${back.toString()}`);
  }
  const session = await requireOnboarded();
  const [categories, rules, needs] = await Promise.all([listCategories({ withProducts: true }),getActiveRules(), getMyNeeds(session)]);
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
  const estimates = await estimatesFor(results, needs, rules).catch(() => undefined);
  return (
    <div className={s.page}>
      <h1 className={s.h1}>Search</h1>
      <SearchForm q={q} category={category} foreign={foreign} categories={categories.filter((c) => c.id !== "uncategorised")} />
      <SearchResults
        q={q}
        category={category}
        results={results}
        fuzzy={fuzzy}
        failed={failed}
        mode="user"
        rules={rules}
        needs={needs}
        estimates={estimates}
        scanHref="/scan"
        foreign={foreign}
        foreignHidden={foreignHidden}
        basePath="/search"
        barcode={barcode}
        related={related}
      />
    </div>
  );
}
