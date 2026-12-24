import type { Metadata } from "next";
import Link from "next/link";
import s from "@/components/ui.module.css";
import type { CatalogueProduct } from "@/lib/catalogue-types";
import { COVERAGE_TARGET, coverageReport, PACK_CHECK_LIMIT, STALE_DAYS, TOP_N } from "@/server/coverage";
import { requireStaff } from "@/server/session";

export const metadata: Metadata = { title: "Catalogue coverage", robots: { index: false } };

const pct = (x: number) => `${Math.round(x * 100)}%`;

/**
 * Catalogue coverage and data work lists (fix plan P1-03…P1-10). Staff only. Every list links to
 * the product editor, where a reviewer fixes it against the pack (four-eyes as usual).
 */
export default async function CoveragePage() {
  await requireStaff();
  const r = await coverageReport();
  const list = (title: string, why: string, items: (CatalogueProduct & { demand?: number })[]) => (
    <section className={s.card}>
      <h2 className={s.cardTitle}>
        {title} ({items.length}
        {items.length === 100 ? "+" : ""})
      </h2>
      <p className={s.note}>{why}</p>
      {items.length > 0 && (
        <ul>
          {items.map((p) => (
            <li key={p.id}>
              <Link href={`/admin/products/${p.id}`}>{p.storedName ?? p.name}</Link> · {p.brand || "no brand"}
              {p.barcode ? ` · ${p.barcode}` : ""}
              {p.demand ? ` · looked up ${p.demand}× in 90 days` : ""}
            </li>
          ))}
        </ul>
      )}
    </section>
  );

  const everydayLines = r.everyday.flatMap((g) => g.lines);
  const everydayAll = everydayLines.length;
  const everydayHave = everydayLines.filter((l) => l.products > 0).length;

  return (
    <div className={s.page}>
      <h1 className={s.h1}>Catalogue coverage</h1>
      <section className={s.card} aria-labelledby="top">
        <h2 id="top" className={s.cardTitle}>
          Top {TOP_N} Nigerian products: {pct(r.top.share)} complete enough to score{" "}
          {r.top.meetsTarget ? "(target met)" : `(target ${pct(COVERAGE_TARGET)})`}
        </h2>
        <p className={s.lead}>
          {r.top.scoreable} of {r.top.size}. Ranked by {r.top.byDemand ? "scans and opens in the last 90 days, then " : ""}priority brands, then name.
          {!r.top.byDemand && " No demand counted yet: the ranking will follow real lookups once there are some."}
        </p>
        <p className={s.note}>
          Live catalogue (verified or unverified, not merged, not demo): {r.counts.live} products, {r.counts.soldInNigeria} sold in Nigeria,{" "}
          {r.counts.shownInSearch} shown in search, {r.scoreable} complete enough to score.
        </p>
        <p className={s.note}>
          {r.counts.packChecked} checked against the pack · {r.counts.autoChecked} auto-checked imports · {r.counts.community} community data ·{" "}
          {r.counts.underReview} data under review. Not live: {r.counts.pending} new, waiting for a second reviewer · {r.counts.rejected} rejected.{" "}
          <Link href="/admin/verify">{r.counts.notYetChecked} not yet checked against a pack</Link>.
        </p>
      </section>

      <section className={s.card} aria-labelledby="brands">
        <h2 id="brands" className={s.cardTitle}>
          Priority Nigerian brands
        </h2>
        <p className={s.note}>
          Each needs its best-selling products in the catalogue, checked against a pack bought in Nigeria (NAFDAC number, full label). Add them in{" "}
          <Link href="/admin/products/new">New product</Link> or <Link href="/admin/import">Import</Link>.
        </p>
        <table className={s.table}>
          <thead>
            <tr>
              <th scope="col">Brand</th>
              <th scope="col">Products</th>
              <th scope="col">Scoreable</th>
              <th scope="col">Checked against pack</th>
            </tr>
          </thead>
          <tbody>
            {r.brands.map((b) => (
              <tr key={b.brand}>
                <th scope="row">
                  <Link href={`/admin/products?q=${encodeURIComponent(b.brand.replace(/ Nigeria$/, ""))}`}>{b.brand}</Link>
                </th>
                <td>{b.products}</td>
                <td>{b.scoreable}</td>
                <td>{b.packChecked === 0 ? <strong>0</strong> : b.packChecked}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className={s.card} aria-labelledby="everyday">
        <h2 id="everyday" className={s.cardTitle}>
          Everyday foods: {everydayHave} of {everydayAll} in the catalogue
        </h2>
        <p className={s.note}>
          The packaged foods found in most Nigerian shops. The ones below aren&apos;t in the catalogue, so a shopper who scans or searches for
          them gets &ldquo;We don&apos;t have this product yet&rdquo;. Open Food Facts and Foodinfo don&apos;t have them either: add each from a
          pack in <Link href="/admin/products/new">New product</Link> (barcode, ingredients, nutrition table).
        </p>
        {r.everyday.map((g) => {
          const missing = g.lines.filter((l) => l.products === 0);
          return (
            <p key={g.group} className={s.lead}>
              <strong>{g.group}:</strong>{" "}
              {missing.length ? missing.map((l) => l.name).join(", ") : "all in the catalogue"}
              .
            </p>
          );
        })}
        <details>
          <summary>Every line, with how many products we have</summary>
          <table className={s.table}>
            <thead>
              <tr>
                <th scope="col">Line</th>
                <th scope="col">Products</th>
                <th scope="col">Scoreable</th>
              </tr>
            </thead>
            <tbody>
              {r.everyday.flatMap((g) =>
                g.lines.map((l) => (
                  <tr key={`${g.group}:${l.name}`}>
                    <th scope="row">
                      <Link href={`/admin/products?q=${encodeURIComponent(l.name)}`}>{l.name}</Link>
                    </th>
                    <td>{l.products === 0 ? <strong>0</strong> : l.products}</td>
                    <td>{l.scoreable}</td>
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </details>
      </section>

      <section className={s.card} aria-labelledby="packcheck">
        <h2 id="packcheck" className={s.cardTitle}>
          Pack-check list: no ingredient list ({r.lists.packCheck.length}
          {r.lists.packCheck.length === PACK_CHECK_LIMIT ? "+" : ""})
        </h2>
        <p className={s.note}>
          Most looked-up first. Shoppers see &ldquo;Ingredients not on record: read the pack&rdquo;, allergy and diet checks say Not enough data,
          and these are never offered as options. Copy the ingredient list from a pack bought in Nigeria. &ldquo;Restored&rdquo; marks products put back
          after the clean-up of 26 November.
        </p>
        {r.lists.packCheck.length > 0 && (
          <table className={s.table}>
            <thead>
              <tr>
                <th scope="col">Product</th>
                <th scope="col">Barcode</th>
                <th scope="col">Looked up (90 days)</th>
                <th scope="col">Note</th>
              </tr>
            </thead>
            <tbody>
              {r.lists.packCheck.map((p) => (
                <tr key={p.id}>
                  <th scope="row">
                    <Link href={`/admin/products/${p.id}`}>{p.storedName ?? p.name}</Link> · {p.brand || "no brand"}
                  </th>
                  <td>{p.barcode ?? ""}</td>
                  <td>{p.demand}</td>
                  <td>{p.restored ? "Restored" : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {list("Top products that can't be scored yet", "Most looked-up first. Fill in the missing label values from the pack.", r.lists.notScoreable)}
      {list("Data under review", "Values that can't be right (sugar above carbohydrate, salt beyond the category). Hidden from verdicts until fixed.", r.lists.underReview)}
      {list("Names that aren't product names", "A barcode, a pack size or label text. Hidden from search until renamed.", r.lists.junkNames)}
      {list("No brand on record", "Shown as \"Brand not on record\" in search. Add the brand from the pack (Retest 1 P1-05).", r.lists.noBrand)}
      {list("Not yet categorised", "Hidden from search and never compared until a category is set.", r.lists.uncategorised)}
      {list("Drink unit assumed", "The label is per 100 g but the product is a drink: confirm the unit from the pack.", r.lists.unitGuessed)}
      {list(`Not checked for ${STALE_DAYS} days`, "Recipes change: re-check these against the pack or the source.", r.lists.stale)}
    </div>
  );
}
