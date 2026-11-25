import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { assess, isPersonal, matchLabel, type Assessment } from "@nutrilens/rules";
import { betterFit } from "@/lib/compare-fit";
import { EvidenceGroups, Pill } from "@/components/product-panels";
import s from "@/components/ui.module.css";
import type { CatalogueProduct } from "@/lib/catalogue-types";
import { toneForAssessment } from "@/lib/view";
import { categoryProducts, getProduct } from "@/server/catalogue";
import { getMyNeeds } from "@/server/dal";
import { withCategoryChecks } from "@/server/results";
import { getActiveRules } from "@/server/rules-store";
import { requireOnboarded } from "@/server/session";

export const metadata: Metadata = { title: "Which fits you better", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const str = (v: unknown) => (typeof v === "string" ? v.slice(0, 80) : "");

export default async function CompareFitPage({ searchParams }: Props) {
  const session = await requireOnboarded();
  const sp = await searchParams;
  const [pa, pb] = await Promise.all([getProduct(str(sp.a)), getProduct(str(sp.b))]);
  if (!pa || !pb) notFound();
  const [needs, rules] = await Promise.all([getMyNeeds(session), getActiveRules()]);
  const checked = async (p: CatalogueProduct) => withCategoryChecks(p, p.categoryId === "uncategorised" ? [] : await categoryProducts(p.categoryId));
  const [a, b] = await Promise.all([checked(pa), checked(pb)]);
  const [ra, rb] = [assess(a, needs, rules), assess(b, needs, rules)];
  const fit = betterFit(ra, rb, { a: a.name, b: b.name });

  return (
    <div className={s.page}>
      <h1 className={s.h1}>Which fits you better?</h1>
      {!isPersonal(needs) && (
        <p className={s.banner}>
          You haven&apos;t added any health needs, so this uses general ratings. <Link href="/profile">Add your health needs</Link>
        </p>
      )}
      <section className={s.card} aria-labelledby="fit">
        <h2 id="fit" className={s.cardTitle}>
          {fit.winner ? (fit.winner === "a" ? a.name : b.name) : "No clear winner"}
        </h2>
        <p className={s.lead}>{fit.why}</p>
      </section>
      <div className={s.cardGrid2}>
        {[
          [a, ra],
          [b, rb],
        ].map(([p, r]) => (
          <section key={(p as CatalogueProduct).id} className={s.card}>
            <h2 className={s.cardTitle}>
              <Link href={`/result/${(p as CatalogueProduct).id}`}>{(p as CatalogueProduct).name}</Link>
            </h2>
            <p className={s.row3}>
              <Pill tone={toneForAssessment(r as Assessment)}>{matchLabel(r as Assessment)}</Pill>
              {(r as Assessment).score !== null && <strong>{(r as Assessment).score}%</strong>}
            </p>
            <EvidenceGroups evidence={(r as Assessment).evidence} />
          </section>
        ))}
      </div>
      <p className={s.note}>
        <Link href={`/compare?a=${encodeURIComponent(a.id)}&b=${encodeURIComponent(b.id)}`}>Back to the nutrient table</Link> · Product
        information, not medical advice.
      </p>
    </div>
  );
}
