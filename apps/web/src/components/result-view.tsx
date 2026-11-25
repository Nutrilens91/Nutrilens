import Link from "next/link";
import { generalLabel, type RulesConfig } from "@nutrilens/rules";
import { matchConfidence, type ResultSnapshot } from "@/lib/catalogue-types";
import { BetterOptions } from "./better-options";
import { OffersSlot } from "./offers-slot";
import { FoodinfoAttribution, IngredientsPanel, NutritionPanel, OffAttribution, ProductFacts, SourceBadge, StatusCard } from "./product-panels";
import { ShareButton } from "./share-button";
import s from "./ui.module.css";

/**
 * The personal result page body (F8). Rendered from a snapshot: either a stored scan (as it
 * was at the time) or a live one. PRIVATE pages only; public pages use the general rating.
 */
export function ResultView({
  snap,
  live,
  rules,
  afterStatus,
  actions,
}: {
  snap: ResultSnapshot;
  live: boolean;
  rules?: RulesConfig;
  /** Shown right under the verdict, e.g. the "Did you eat this?" log panel (F13). */
  afterStatus?: React.ReactNode;
  /** Extra buttons in the action row, e.g. Save (F15). */
  actions?: React.ReactNode;
}) {
  const { product: p, assessment: a } = snap;
  const unit = p.kind === "drink" ? "ml" : "g";
  const conf = matchConfidence(snap.method, p.source);

  return (
    <>
      <div className={s.pageHead}>
        <div className={s.pageHeadText}>
          <p className={s.kicker}>
            {p.brand} · {p.packSize ? `${p.packSize} ${unit} · ` : ""}
            {p.categoryName}
          </p>
          <h1 className={s.h1}>{p.name}</h1>
          <p className={s.row3}>
            <SourceBadge product={p} />
            {p.barcode && <span className={`${s.note} ${s.mono}`}>Barcode {p.barcode}</span>}
          </p>
        </div>
      </div>

      <div className={s.split}>
        <div className={s.splitMain}>
          <StatusCard assessment={a} />
          {afterStatus}

          <BetterOptions snap={snap} show="options" />

          <div className={s.cardGrid2}>
            <NutritionPanel product={p} generalText={generalLabel(snap.generalScore, p)} rules={rules} rated={a.status !== "not_assessed"} />
            <IngredientsPanel product={p} chips={snap.chips} />
          </div>
          <BetterOptions snap={snap} show="tips" />
          <ProductFacts product={p} />
          {p.source === "off" && <OffAttribution href={p.sourceRef} />}
          {p.source === "foodinfo" && <FoodinfoAttribution />}
        </div>

        <aside className={s.splitAside} aria-label="About this result">
          <div className={s.card}>
            <p className={s.cardTitle}>Actions</p>
            <div className={s.row3}>
              {actions}
              <Link className={s.btnSecondary} href={`/compare?a=${encodeURIComponent(p.id)}`}>
                Compare
              </Link>
              <ShareButton productId={p.id} title={p.name} />
              <Link className={s.btnSecondary} href={`/report?product=${encodeURIComponent(p.id)}`}>
                Report a problem
              </Link>
            </div>
          </div>
          <div className={s.grid2}>
            <div className={s.card}>
              <p className={s.note}>Product match</p>
              <p className={s.cardTitle}>{conf.level === "high" ? "Confident" : "Check the pack"}</p>
              <p className={s.note}>{conf.text}</p>
            </div>
            <div className={s.card}>
              <p className={s.note}>Data completeness</p>
              <p className={s.cardTitle}>{p.completeness} of 6 fields</p>
              <p className={s.note}>Name, brand, pack size, ingredients, full nutrition panel, category.</p>
            </div>
          </div>

          {/* Offers are joined after ranking: nothing in them can change the result above (C1). */}
          {/* No "where to buy" under a Not suitable result, or for alcohol, supplements and baby food. */}
          {a.status !== "not_suitable" && a.status !== "not_assessed" && <OffersSlot product={p} />}

          <p className={s.note}>
            {live ? "Checked just now" : `Checked ${new Date(snap.createdAt).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" })}`}{" "}
            · <Link href="/rules">rules version {a.rulesVersion}</Link>
            {a.engineVersion && a.engineVersion !== a.rulesVersion ? ` (engine ${a.engineVersion})` : ""} · product data version {p.versionNo}.
            Product information, not medical advice.
          </p>
        </aside>
      </div>
    </>
  );
}
