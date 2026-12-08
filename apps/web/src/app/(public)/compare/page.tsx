import type { Metadata } from "next";
import Link from "next/link";
import { compareNutrients, formatNutrient, hasValue, NUTRIENT_LABEL } from "@nutrilens/rules";
import f from "@/components/forms.module.css";
import r from "@/components/result.module.css";
import { SignedInFrame } from "@/components/signed-in-frame";
import { ResultThumb, SourceBadge } from "@/components/product-panels";
import { SignedInSwitch } from "@/components/signed-in";
import s from "@/components/ui.module.css";
import type { CatalogueProduct } from "@/lib/catalogue-types";
import { foodinfoImageUrl } from "@/lib/foodinfo-image";
import { categoryProducts, getProduct, searchProducts } from "@/server/catalogue";

export const metadata: Metadata = { title: "Compare products", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const str = (v: unknown) => (typeof v === "string" ? v.slice(0, 80) : "");

/**
 * Compare (F12, B4): the person picks both products; nothing is auto-picked. Values per 100 g/ml,
 * the lower value in bold, and no overall winner for everyone. Public: nutrition only, no personal
 * data; the personal verdict is on /compare/fit (fix plan P4-09).
 */
export default async function ComparePage({ searchParams }: Props) {
  const sp = await searchParams;
  const [a, b] = await Promise.all([str(sp.a) ? getProduct(str(sp.a)) : null, str(sp.b) ? getProduct(str(sp.b)) : null]);
  const q = str(sp.q);

  return (
    <SignedInFrame>
      <h1 className={s.h1}>Compare</h1>
      {!a ? (
        <Picker title="Pick the first product" q={q} exclude={null} params={{}} />
      ) : !b ? (
        <>
          <p className={s.lead}>
            Comparing <strong>{a.name}</strong> with…
          </p>
          <Picker title="Pick a product to compare with" q={q} exclude={a} params={{ a: a.id }} />
        </>
      ) : (
        <Table a={a} b={b} />
      )}
    </SignedInFrame>
  );
}

async function Picker({ title, q, exclude, params }: { title: string; q: string; exclude: CatalogueProduct | null; params: Record<string, string> }) {
  const sameCategory = exclude && !q ? (await categoryProducts(exclude.categoryId)).filter((p) => p.id !== exclude.id) : [];
  const found = q ? (await searchProducts(q)).products.filter((p) => p.id !== exclude?.id) : [];
  const list = q ? found : sameCategory;
  const slot = exclude ? "b" : "a";
  return (
    <section className={s.stack} aria-labelledby="pick">
      <h2 id="pick" className={s.cardTitle}>
        {title}
      </h2>
      <form method="get" action="/compare" role="search" className={s.searchRow}>
        {Object.entries(params).map(([k, v]) => (
          <input key={k} type="hidden" name={k} value={v} />
        ))}
        <label className="visually-hidden" htmlFor="cq">
          Search products to compare
        </label>
        <input id="cq" name="q" type="search" defaultValue={q} className={f.input} placeholder="Name, brand or barcode" inputMode="search" />
        <button className={s.btnSecondary} type="submit">
          Search
        </button>
      </form>
      {exclude && !q && <p className={s.note}>Other products in {exclude.categoryName}:</p>}
      {list.length === 0 && (
        <p className={s.lead}>
          {q ? <>No products match &ldquo;{q}&rdquo;.</> : exclude ? "There are no other products in this category yet. Search for any product above." : "Search for a product above."}
        </p>
      )}
      {list.map((p) => (
        <Link key={p.id} className={s.resultItem} href={`/compare?${new URLSearchParams({ ...params, [slot]: p.id })}`}>
          <ResultThumb name={p.name} src={p.source === "foodinfo" ? foodinfoImageUrl(p.imageUrl) : null} />
          <span className={s.resultBody}>
            <span className={s.listTitle}>{p.name}</span>
            <span className={s.listSub}>
              {p.brand} · {p.categoryName}
            </span>
          </span>
          <span className={s.resultLabels}>
            <SourceBadge product={p} />
          </span>
        </Link>
      ))}
    </section>
  );
}

function Table({ a, b }: { a: CatalogueProduct; b: CatalogueProduct }) {
  const rows = compareNutrients(a, b);
  const unitA = a.kind === "drink" ? "ml" : "g";
  const unitB = b.kind === "drink" ? "ml" : "g";
  const cell = (v: number | null, n: (typeof rows)[number]["nutrient"], lower: boolean) =>
    hasValue(v) ? (
      <span className={lower ? s.lower : undefined}>
        {formatNutrient(n, v)}
        {lower && <span className="visually-hidden"> (lower)</span>}
      </span>
    ) : (
      "Not on label"
    );
  return (
    <section className={s.card} aria-labelledby="cmp">
      <h2 id="cmp" className={s.cardTitle}>
        Per 100 {unitA === unitB ? unitA : `${unitA} / ${unitB}`}
      </h2>
      {unitA !== unitB && <p className={s.note}>One is a food and one a drink, so the values are per 100 g and per 100 ml.</p>}
      <table className={`${s.table} ${r.compareTable}`}>
        <thead>
          <tr>
            <th scope="col">
              <span className="visually-hidden">Nutrient</span>
            </th>
            {[a, b].map((p) => (
              <th key={p.id} scope="col">
                <Link href={`/p/${p.id}`}>{p.name}</Link>
                <br />
                <SourceBadge product={p} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.nutrient}>
              <th scope="row">{NUTRIENT_LABEL[r.nutrient]}</th>
              <td>{cell(r.a, r.nutrient, r.lower === "a")}</td>
              <td>{cell(r.b, r.nutrient, r.lower === "b")}</td>
            </tr>
          ))}
          {/* The rest of the label that most people compare (fix plan P2-01…P2-03). */}
          {(
            [
              ["Carbohydrate", a.carbs_g, b.carbs_g],
              ["Fibre", a.fibre_g, b.fibre_g],
              ["Protein", a.protein_g, b.protein_g],
            ] as const
          ).map(([label, x, y]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td>{hasValue(x) ? `${x} g` : "Not on label"}</td>
              <td>{hasValue(y) ? `${y} g` : "Not on label"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className={s.note}>
        Lower values are in bold (the five rated nutrients). For everyone there&apos;s no overall winner: what matters depends on your
        needs.{" "}
        <Link href={`/compare?a=${encodeURIComponent(a.id)}`}>Change the second product</Link>
      </p>
      {/* Signed in, NutriLens names the better fit for your profile (fix plan P4-09). */}
      <Link className={s.btn} href={`/compare/fit?a=${encodeURIComponent(a.id)}&b=${encodeURIComponent(b.id)}`}>
        Which fits my health needs better?
      </Link>
      <SignedInSwitch guest={<p className={s.note}>Uses your health profile, so you&apos;ll be asked to sign in.</p>} user={<p className={s.note}>Uses your health profile.</p>} />
    </section>
  );
}
