import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { assess, generalLabel, NO_NEEDS, notAssessed, notAssessedText, recommend, RELATED_CATEGORIES, relatedOptions, wantsBetterOption } from "@nutrilens/rules";
import { GuestHistoryRecorder } from "@/components/guest-history";
import { JsonLd } from "@/components/json-ld";
import { OffersSlot } from "@/components/offers-slot";
import { EvidenceGroups, FoodinfoAttribution, IngredientsPanel, NutritionPanel, OffAttribution, Pill, ProductFacts, ProductHero } from "@/components/product-panels";
import { PublicBar } from "@/components/public-bar";
import r from "@/components/result.module.css";
import { SignedInSwitch } from "@/components/signed-in";
import { StaffProductLinksClient } from "@/components/staff-links-client";
import s from "@/components/ui.module.css";
import { trustOf } from "@/lib/catalogue-types";
import { estimateSource } from "@/lib/estimate";
import { estimatesFor, typicalFor } from "@/server/estimates";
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
  // Too thin a record for a rating: an estimate, from searches already made and what is usual for its kind.
  const estimate = (await estimatesFor([product], undefined, rules)).get(product.id);
  const estimateFrom = estimate ? estimateSource(estimate, await typicalFor(product)) : "";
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
  // Still nothing: what is clearly lower in something this product is high in, then the closest
  // thing from a related category, said to be a different kind of product (re-audit of
  // 2026-12-10: the signed-in result had this fallback and the guest page didn't).
  let otherKind = false;
  if (!optionList.length && options) {
    optionList = options.nearMatches;
    const relatedIds = optionList.length ? [] : (RELATED_CATEGORIES[product.categoryId] ?? []);
    if (relatedIds.length) {
      const related = (await Promise.all(relatedIds.map((id) => categoryProducts(id).catch(() => [])))).flat();
      optionList = relatedOptions(product, related, NO_NEEDS, rules, 3);
      otherKind = optionList.length > 0;
    }
  }
  // Supplements, infant formula: shown, never rated or promoted.
  const outside = notAssessed(product);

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
      <ProductHero product={product} />
      {/* F2: staff only, decided in the browser (this page never reads the session). */}
      <StaffProductLinksClient productId={product.id} />

      {/* The general rating and what to do next, in one place. */}
      <section className={`${s.status} ${s[estimate ? estimate.tone : outside || general.underReview ? "neutral" : toneForGeneral(score)]}`} aria-labelledby="general-rating">
        <div>
          <p className={s.statusKicker}>General rating</p>
          {/* Fix list 2026-11-28 P1-2: a record that may be another country's recipe is an estimate. */}
          <h2 id="general-rating" className={s.statusLabel}>
            {outside ? "Not rated" : estimate ? `${estimate.label} (estimate)` : label}
            {!outside && general.originUnconfirmed && !general.underReview && score !== null ? " (estimate)" : ""}
          </h2>
        </div>
        {outside ? (
          <p>{notAssessedText(outside)}</p>
        ) : (
          <>
            <p>
              For anyone, not personalised. {estimate ? `${estimateFrom} We have limited information on this product. ` : ""}
              <SignedInSwitch
                guest={<>Sign in to check this product against your health needs and allergies.</>}
                user={<>See how this product fits your health needs and allergies.</>}
              />
            </p>
            <div className={r.verdictActions}>
              <Link className={s.btn} href={`/result/${product.id}`}>
                See your match
              </Link>
              <Link className={s.btnSecondary} href={`/compare?a=${encodeURIComponent(product.id)}`}>
                Compare with another product
              </Link>
            </div>
          </>
        )}
      </section>

      {dataNotes.length > 0 && (
        <div className={s.card} role="note">
          <p className={s.cardTitle}>{general.underReview ? "Data under review" : "Check the pack"}</p>
          <EvidenceGroups evidence={dataNotes} />
        </div>
      )}

      {optionList.length > 0 && (
        <section className={s.stack} aria-labelledby="guest-options">
          <h2 id="guest-options" className={s.cardTitle}>
            {otherKind ? "Healthier options of another kind" : `Healthier options in ${product.categoryName.toLowerCase()}`}
          </h2>
          <p className={s.note}>
            {otherKind
              ? `Nothing in ${product.categoryName.toLowerCase()} rates clearly better. These are a different kind of product, not a like-for-like swap.`
              : "General ratings for anyone, from the same category."}{" "}
            <SignedInSwitch guest={<>Sign in to see options that pass your own health needs and allergies.</>} user={<>Open &quot;See your match&quot; for options that pass your own checks.</>} />
          </p>
          <ul className={s.cardGrid}>
            {optionList.map((x) => (
              <li key={x.product.id}>
                <Link href={`/p/${x.product.id}`} className={s.listItemStack}>
                  <span>
                    <span className={s.listTitle}>{x.product.name}</span>
                    <br />
                    <span className={s.listSub}>
                      {x.product.brand}
                      {x.reasons.length ? ` · ${x.reasons.join(" · ")}` : ""}
                    </span>
                  </span>
                  <span className={s.row3}>
                    {/* The same words as guest search (Retest 2 R7). */}
                    <Pill tone={toneForGeneral(x.assessment.score)}>{generalLabel(x.assessment.score, x.product)}</Pill>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className={s.cardGrid2}>
        <NutritionPanel product={product} generalText={label} rules={rules} rated={!outside} />
        {/* Beside the (long) label table on a wide screen; after it on a phone. */}
        <div className={s.splitMain}>
          <IngredientsPanel product={product} rules={rules} />
          <ProductFacts product={product} />
        </div>
      </div>
      {/* Joined after the rating: offers never affect scores or alternatives (C1). */}
      {!outside && <OffersSlot product={product} />}
      <footer className={r.pageFoot}>
        <p className={s.note}>
          Something wrong on this page? <Link href={`/report?product=${encodeURIComponent(product.id)}`}>Report a problem</Link>
        </p>
        {product.source === "off" && <OffAttribution href={product.sourceRef} checked={trustOf(product) === "pack_checked"} />}
        {product.source === "foodinfo" && <FoodinfoAttribution checked={trustOf(product) === "pack_checked"} />}
        <p className={s.note}>NutriLens gives product information, not medical advice. Always check the pack.</p>
      </footer>
    </main>
  );
}
