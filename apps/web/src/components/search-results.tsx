import Link from "next/link";
import { Suspense } from "react";
import { assess, barcodeProblemText, generalLabel, generalScore, isPersonal, matchLabel, type HealthNeeds, type RulesConfig } from "@nutrilens/rules";
import type { CatalogueProduct } from "@/lib/catalogue-types";
import type { Estimate } from "@/lib/estimate";
import { foodinfoImageUrl } from "@/lib/foodinfo-image";
import { toneForAssessment, toneForGeneral } from "@/lib/view";
import type { BarcodeSearch } from "@/server/catalogue";
import { offSearchWanted, outsideLookups } from "@/server/off-search";
import { NotFoundProduct } from "./not-found-product";
import { OffSearchResults } from "./off-search-results";
import { PendingForm } from "./pending-form";
import { Pill, ResultThumb } from "./product-panels";
import s from "./ui.module.css";

/**
 * Search results (F7, B5). Guests get links to public pages (crawlable). Signed-in people get
 * buttons that POST a "search" scan, so picking a result creates a stored result.
 *
 * With few matches of our own, or only typo-tolerant guesses (and no category filter), Open Food Facts is searched too,
 * worldwide, and its candidates stream in below ours.
 */
export function SearchResults({
  q,
  category,
  results,
  fuzzy,
  failed,
  mode,
  scanHref,
  rules,
  needs,
  foreign = false,
  foreignHidden = 0,
  basePath,
  barcode,
  related,
  estimates,
}: {
  /** Estimated ratings for the results whose record is too thin for one, by product id. */
  estimates?: ReadonlyMap<string, Estimate>;
  q: string;
  /** What a search typed as a barcode found (B2 to B5). */
  barcode?: BarcodeSearch;
  category?: string;
  results: CatalogueProduct[];
  fuzzy: boolean;
  failed: boolean;
  mode: "guest" | "user";
  scanHref: string;
  rules?: RulesConfig;
  /** Signed-in only: each result also shows how it fits these needs (private pages only). */
  needs?: HealthNeeds;
  /** Products not sold in Nigeria are included (fix plan P1-01). */
  foreign?: boolean;
  /** How many matches were left out because they aren't sold in Nigeria. */
  foreignHidden?: number;
  /** "/search" or "/browse", for the "show them" link. */
  basePath?: string;
  /** Nothing matched the name: `results` are the other products of the kind of food searched for. */
  related?: { categoryId: string; categoryName: string };
}) {
  const personal = mode === "user" && needs && isPersonal(needs) ? needs : null;
  if (failed)
    return (
      <p role="alert" className={s.banner}>
        Search isn&apos;t working right now. Try again in a moment, or <Link href={scanHref}>scan the barcode</Link>.
      </p>
    );
  // Other products of the same kind aren't matches: Open Food Facts is still asked for the name.
  const withOff = offSearchWanted(q, category || undefined, results.length, fuzzy || !!related);
  const off = withOff ? (
    <Suspense
      key={q}
      fallback={
        <p className={s.note} role="status">
          Also checking Open Food Facts…
        </p>
      }
    >
      <OffSearchResults q={q} exclude={results.map((p) => p.barcode).filter((b): b is string => !!b)} mode={mode} scanHref={scanHref} includeForeign={foreign} localCount={results.length} />
    </Suspense>
  ) : null;

  const link = (on: boolean) => {
    const sp = new URLSearchParams({ ...(q ? { q } : {}), ...(category ? { category } : {}), ...(on ? { foreign: "1" } : {}) });
    const qs = sp.toString();
    return `${basePath ?? ""}${qs ? `?${qs}` : ""}`;
  };
  // Products from other countries are hidden unless asked for, and say so (fix plan P1-01).
  const foreignNote =
    basePath && foreignHidden > 0 && !foreign ? (
      <p className={s.note}>
        Showing products sold in Nigeria. {foreignHidden} more {foreignHidden === 1 ? "match isn't" : "matches aren't"} sold here as far
        as we know. <Link href={link(true)}>Show them too</Link>
      </p>
    ) : basePath && foreign ? (
      <p className={s.note}>
        Including products not sold in Nigeria: their recipe and pack can differ. <Link href={link(false)}>Nigerian products only</Link>
      </p>
    ) : null;

  // A barcode: answered as the scan page would (B4, B5).
  if (!results.length && barcode?.kind === "mistyped")
    return (
      <section className={s.card} aria-live="polite">
        <h2 className={s.cardTitle}>No product has barcode {barcode.digits}</h2>
        <p role="alert" className={s.lead}>
          {barcodeProblemText("check_digit")}
        </p>
        <p className={s.lead}>
          Or <Link href={scanHref}>scan the barcode</Link> instead.
        </p>
      </section>
    );
  if (!results.length && barcode?.kind === "missing")
    return (
      <div aria-live="polite">
        <NotFoundProduct barcode={barcode.gtin} removed={barcode.removed} searchHref={basePath ?? scanHref} />
      </div>
    );
  const endsIn = barcode?.kind === "suffix" ? barcode.digits : null;

  if (!results.length)
    return (
      <>
        {foreignNote}
        <section className={s.card} aria-live="polite">
          <h2 className={s.cardTitle}>{q ? <>No products match &ldquo;{q}&rdquo;</> : "No products in this category yet"}</h2>
          <p className={s.lead}>
            {withOff ? "Nothing in our catalogue yet. " : null}
            Check the spelling, try the brand name or fewer words, or <Link href={scanHref}>scan the barcode</Link>
            {outsideLookups() ? <>: products we don&apos;t have yet may be found in Open Food Facts.</> : "."}
          </p>
          {mode === "user" && q.trim().length >= 2 && <RateByName q={q} />}
          {q.trim().length >= 2 && <AddForReview mode={mode} />}
        </section>
        {off}
      </>
    );
  return (
    <section className={s.stack} aria-live="polite" aria-label="Search results">
      {related && (
        <div className={s.card}>
          <h2 className={s.cardTitle}>No product is named &ldquo;{q}&rdquo; yet</h2>
          <p className={s.lead}>
            These are the other products we have in {related.categoryName}. If yours isn&apos;t one of them,{" "}
            <Link href={scanHref}>scan its barcode</Link> or <Link href="/scan/label">check it from a photo of the label</Link>.
          </p>
          {mode === "user" && <RateByName q={q} />}
          <AddForReview mode={mode} />
        </div>
      )}
      <p className={s.note}>
        {results.length} {results.length === 1 ? "product" : "products"}
        {related ? <> in {related.categoryName}</> : null}
        {endsIn ? <> with a barcode ending in {endsIn}</> : null}
        {fuzzy && q ? <> close to &ldquo;{q}&rdquo; (no exact match)</> : null}
        {personal ? ". Labels show how each fits your health needs; open one to see healthier options." : null}
      </p>
      {foreignNote}
      <div className={s.cardGrid}>
      {results.map((p) => {
        const score = generalScore(p, rules);
        const fit = personal ? assess(p, personal, rules) : null;
        const est = estimates?.get(p.id);
        const body = (
          <>
            <ResultThumb name={p.name} src={p.source === "foodinfo" ? foodinfoImageUrl(p.imageUrl) : null} />
            <span className={s.resultBody}>
              <span className={s.listTitle}>{p.name}</span>
              <span className={s.listSub}>
                {/* Every card names a brand, or says it isn't recorded (Retest 1 P4-14). */}
                {p.brand ? `${p.brand} · ` : "Brand not on record · "}
                {p.packSize ? `${p.packSize} ${p.kind === "drink" ? "ml" : "g"} · ` : ""}
                {p.categoryName}
              </span>
              {endsIn && p.barcode && (
                <span className={s.listSub}>
                  Barcode ends in {endsIn} ({p.barcode})
                </span>
              )}
            </span>
            {/* The verdict first, then how far the data was checked. */}
            <span className={s.resultLabels}>
                {est ? (
                  <Pill tone={est.tone}>
                    {personal && <span className="visually-hidden">For you: </span>}
                    {est.label} (estimate)
                  </Pill>
                ) : fit ? (
                  <Pill tone={toneForAssessment(fit)}>
                    <span className="visually-hidden">For you: </span>
                    {matchLabel(fit)}
                  </Pill>
                ) : (
                  <Pill tone={toneForGeneral(score)}>{generalLabel(score, p)}</Pill>
                )}
                {p.soldInNigeria === false && <Pill tone="neutral">Not sold in Nigeria</Pill>}
            </span>
          </>
        );
        return mode === "guest" ? (
          <Link key={p.id} href={`/p/${p.id}`} className={s.resultItem}>
            {body}
          </Link>
        ) : (
          // Says "Opening…" at once and ignores a second tap (fix list 2026-11-28 P1-4).
          <PendingForm key={p.id} action="/api/scans" className={s.listForm} label={p.name} fallbackHref={`/result/${encodeURIComponent(p.id)}`}>
            <input type="hidden" name="productId" value={p.id} />
            <input type="hidden" name="method" value="search" />
            {/* Its name for screen readers is what it shows: name, brand, category and the labels.
                (A separate aria-label left out part of the visible text, WCAG 2.5.3.) */}
            <button type="submit" className={s.resultButton}>
              {body}
            </button>
          </PendingForm>
        );
      })}
      </div>
      {/* The list may not hold the one in their hand. */}
      {mode === "user" && !related && !barcode && q.trim().length >= 2 && (
        <p className={s.note}>
          Not the one you have? <Link href={`/check?name=${encodeURIComponent(q.trim())}`} prefetch={false}>Get a rating for &ldquo;{q.trim()}&rdquo;</Link>, or{" "}
          <Link href="/submit">send yours in for review</Link> so it joins the library.
        </p>
      )}
      {off}
    </section>
  );
}

/**
 * A product the library doesn't hold (owner's decision, 2026-12-29): the shopper can send it in.
 * Staff review it before it joins, so nothing unchecked is added on the spot.
 */
function AddForReview({ mode }: { mode: "user" | "guest" }) {
  return (
    <>
      <p className={s.lead}>
        <strong>Have the pack?</strong> Send it in with three photos (front, ingredients, nutrition table). Our team reviews it, then it joins the
        NutriLens library for everyone.
      </p>
      <p>
        <Link className={s.btnSecondary} href="/submit">
          Add this product for review
        </Link>
      </p>
      {mode === "guest" && <p className={s.note}>You&apos;ll need to sign in first.</p>}
    </>
  );
}

/** A rating by name alone (/check). A button, not automatic: results refresh with every letter typed, and each new name is a web search. */
function RateByName({ q }: { q: string }) {
  return (
    <p>
      <Link className={s.btn} href={`/check?name=${encodeURIComponent(q.trim())}`} prefetch={false}>
        Get a rating for &ldquo;{q.trim()}&rdquo;
      </Link>
    </p>
  );
}
