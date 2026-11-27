import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { assess, generalLabel, NO_NEEDS, notAssessed, notAssessedText, recommend, wantsBetterOption } from "@nutrilens/rules";
import { GuestHistoryRecorder } from "@/components/guest-history";
import { JsonLd } from "@/components/json-ld";
import { OffersSlot } from "@/components/offers-slot";
import { EvidenceGroups, FoodinfoAttribution, IngredientsPanel, NutritionPanel, OffAttribution, Pill, ProductFacts, SourceBadge } from "@/components/product-panels";
import { PublicBar } from "@/components/public-bar";
import { SignedInSwitch } from "@/components/signed-in";
import { StaffProductLinksClient } from "@/components/staff-links-client";
import s from "@/components/ui.module.css";
import { toneForGeneral } from "@/lib/view";
import { categoryProducts, getProductById } from "@/server/catalogue";
import { withCategoryChecks } from "@/server/results";
import { getActiveRules } from "@/server/rules-store";

/**
 * PUBLIC product page (F9, loophole W2).
 * This file must never read the session or cookies (ESLint blocks the imports), so it can
 * only ever show the general rating. Personal results live at /result/[id] and /scans/[id].
 */

type Props = { params: Promise<{ id: string }> };

async function load(id: string) {
  const found = await getProductById(id);
  if (!found) notFound();
  // Merged duplicates keep working links (A3).
  if ("redirect" in found) permanentRedirect(`/p/${found.redirect}`);
  return found.product;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const found = await getProductById((await params).id);
  if (!found || !("product" in found)) return { title: "Product not found" };
  const p = found.product;
  return {
    title: `${p.name} (${p.brand})`,
    description: `Nutrition, ingredients and general rating for ${p.name}${p.packSize ? `, ${p.packSize} ${p.kind === "drink" ? "ml" : "g"}` : ""}.`,
    // Unchecked community data isn't offered to search engines as our page (D4).
    robots: p.status === "verified" ? undefined : { index: false },
  };
}

export default async function PublicProductPage({ params }: Props) {
  const loaded = await load((await params).id);
  const rules = await getActiveRules();
  const candidates = loaded.categoryId === "uncategorised" ? [] : await categoryProducts(loaded.categoryId);
  // The same data checks as a personal result (fix plan P0-05: a "less sugar" drink with more
  // sugar than the regular one is "Data under review" here too).
  const product = withCategoryChecks(loaded, candidates);
  const general = assess(product, NO_NEEDS, rules);
  const score = general.score;
  const label = general.underReview ? "Data under review" : generalLabel(score, product);
  // What a guest should know about the data itself (origin, values under review, blanks).
  const dataNotes = general.evidence.filter((e) => e.code === "data");
  // Guests see general healthier options in the category too (fix plan P4-08). Never personal.
  const options = !notAssessed(product) && wantsBetterOption(general) ? recommend(product, candidates, NO_NEEDS, rules, { limit: 3 }) : null;
  let optionList = options ? [...options.verified, ...options.unverified] : [];
  // A guest on a Poor product sees something better in the category even when nothing passes
  // the full bar (Retest 1 P4-08): products sold here with a clearly higher general score,
  // labelled as not yet checked.
  if (!optionList.length && options && !notAssessed(product) && score !== null && score < 50) {
    optionList = candidates
      .filter((q) => q.id !== product.id && q.kind === product.kind && q.soldInNigeria !== false && !q.demo && !q.junkName)
      .map((q) => ({ product: q, assessment: assess(q, NO_NEEDS, rules), reasons: [] as string[] }))
      .filter((x) => x.assessment.status === "scored" && (x.assessment.score ?? 0) >= score + 15 && (x.assessment.score ?? 0) >= 50)
      .sort((x, y) => (y.assessment.score ?? 0) - (x.assessment.score ?? 0))
      .slice(0, 3);
  }
  // Alcohol, supplements, baby food: shown, never rated or promoted.
  const outside = notAssessed(product);
  const unit = product.kind === "drink" ? "ml" : "g";

  return (
    <main id="main" className={s.page}>
      <PublicBar />
      <GuestHistoryRecorder productId={product.id} />
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "Product",
          name: product.name,
          brand: { "@type": "Brand", name: product.brand },
          category: product.categoryName,
          ...(product.barcode ? { gtin: product.barcode } : {}),
        }}
      />
      <div className={s.stack}>
        <p className={s.kicker}>
          {product.brand} · {product.packSize ? `${product.packSize} ${unit} · ` : ""}
          {product.categoryName}
        </p>
        <h1 className={s.h1}>{product.name}</h1>
        <p className={s.row3}>
          <Pill tone={general.underReview ? "neutral" : toneForGeneral(score)}>General rating: {label}</Pill>
          <SourceBadge product={product} />
        </p>
        {/* F2: staff only, decided in the browser (this page never reads the session). */}
        <StaffProductLinksClient productId={product.id} />
      </div>

      {dataNotes.length > 0 && (
        <div className={s.card} role="note">
          <p className={s.cardTitle}>{general.underReview ? "Data under review" : "Check the pack"}</p>
          <EvidenceGroups evidence={dataNotes} />
        </div>
      )}

      {outside ? (
        <div className={s.card}>
          <p className={s.cardTitle}>Not rated</p>
          <p className={s.lead}>{notAssessedText(outside)}</p>
        </div>
      ) : (
        <div className={s.card}>
          <p className={s.cardTitle}>Is it right for you?</p>
          <p className={s.lead}>
            <SignedInSwitch
              guest={<>Sign in to check this product against your health needs and allergies.</>}
              user={<>See how this product fits your health needs and allergies.</>}
            />
          </p>
          <Link className={s.btn} href={`/result/${product.id}`}>
            See your match
          </Link>
          <Link className={s.note} href={`/compare?a=${encodeURIComponent(product.id)}`}>
            Compare with another product
          </Link>
        </div>
      )}

      {optionList.length > 0 && (
        <section className={s.stack} aria-labelledby="guest-options">
          <h2 id="guest-options" className={s.cardTitle}>
            Healthier options in {product.categoryName.toLowerCase()}
          </h2>
          <p className={s.note}>
            General ratings for anyone, from the same category.{" "}
            <SignedInSwitch guest={<>Sign in to see options that pass your own health needs and allergies.</>} user={<>Open &quot;See your match&quot; for options that pass your own checks.</>} />
          </p>
          <ul className={s.cardGrid}>
            {optionList.map((x) => (
              <li key={x.product.id}>
                <Link href={`/p/${x.product.id}`} className={s.listItem}>
                  <span>
                    <span className={s.listTitle}>{x.product.name}</span>
                    <br />
                    <span className={s.listSub}>
                      {x.product.brand}
                      {x.reasons.length ? ` · ${x.reasons.join(" · ")}` : ""}
                    </span>
                  </span>
                  <span className={s.row3}>
                    {!x.product.verified && <Pill tone="neutral">Not yet checked against pack</Pill>}
                    {/* The same words as guest search (Retest 2 R7). */}
                    <Pill tone={toneForGeneral(x.assessment.score)}>{generalLabel(x.assessment.score, x.product)}</Pill>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <NutritionPanel product={product} generalText={label} rules={rules} rated={!outside} />
      <IngredientsPanel product={product} rules={rules} />
      <ProductFacts product={product} />
      {/* Joined after the rating: offers never affect scores or alternatives (C1). */}
      {!outside && <OffersSlot product={product} />}
      <p className={s.note}>
        Something wrong on this page? <Link href={`/report?product=${encodeURIComponent(product.id)}`}>Report a problem</Link>
      </p>
      {product.source === "off" && <OffAttribution href={product.sourceRef} />}
      {product.source === "foodinfo" && <FoodinfoAttribution />}
      <p className={s.note}>NutriLens gives product information, not medical advice. Always check the pack.</p>
    </main>
  );
}
