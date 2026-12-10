import Link from "next/link";
import { generalLabel, type Evidence, type RulesConfig } from "@nutrilens/rules";
import { matchConfidence, trustOf, type ResultSnapshot } from "@/lib/catalogue-types";
import { completenessView } from "@/lib/completeness";
import r from "./result.module.css";
import { BetterOptions, optionCount } from "./better-options";
import { OffersSlot } from "./offers-slot";
import { FoodinfoAttribution, IngredientsPanel, NutritionPanel, OffAttribution, ProductFacts, ProductHero, SourceBadge, StatusCard } from "./product-panels";
import { ShareButton } from "./share-button";
import s from "./ui.module.css";

/** Evidence that makes a Not suitable verdict a hard stop: allergies and the person's own avoid words. */
const HARD_STOP: ReadonlySet<Evidence["code"]> = new Set(["allergen", "custom_avoid"]);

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
  nextStep,
  explain,
  impressionId,
}: {
  snap: ResultSnapshot;
  live: boolean;
  rules?: RulesConfig;
  /** Shown right under the verdict, e.g. the "Did you eat this?" log panel (F13). */
  afterStatus?: React.ReactNode;
  /** Extra buttons in the next-step row under the verdict, e.g. Save (F15). */
  actions?: React.ReactNode;
  /** The page's own step in that row, e.g. "Add to my history" on a live result. */
  nextStep?: React.ReactNode;
  /** The plain-language explanation (ai-explanation.tsx), straight under the verdict. */
  explain?: React.ReactNode;
  /** A stored result of someone who opted in to recommendation events: see BetterOptions. */
  impressionId?: string;
}) {
  const { product: p, assessment: a } = snap;
  const conf = matchConfidence(snap.method, p.source, trustOf(p) === "pack_checked");
  const done = completenessView(p);
  // An allergy, intolerance or avoid-word match that decides the verdict (fix list 2026-11-28 P1-7).
  const allergyStop = a.status === "not_suitable" ? a.evidence.filter((e) => HARD_STOP.has(e.code)) : [];
  // No "where to buy" under a Not suitable result, or for alcohol, supplements and baby food.
  const buyable = a.status !== "not_suitable" && a.status !== "not_assessed";
  // The one next step under the verdict: when this isn't a good fit, the better options.
  const better = optionCount(snap);

  return (
    <>
      {allergyStop.length > 0 && (
        <section className={r.hardStop} role="alert" aria-labelledby="hard-stop">
          <h2 id="hard-stop" className={r.hardStopTitle}>
            Not suitable for you: don&apos;t eat this
          </h2>
          <ul>
            {allergyStop.map((e) => (
              <li key={e.text}>{e.text}</li>
            ))}
          </ul>
          <p>
            Always check the pack too: recipes change. <a href="/help/allergies">Living with a severe allergy</a>
          </p>
        </section>
      )}
      <ProductHero product={p}>
        <p className={s.row3}>
          <SourceBadge product={p} />
          {p.barcode && <span className={`${s.note} ${s.mono}`}>Barcode {p.barcode}</span>}
        </p>
      </ProductHero>

      <div className={s.split}>
        <div className={s.splitMain}>
          <StatusCard assessment={a} packNote={allergyStop.length === 0} />
          {/* What to do next, straight under the verdict (UI review 2026-12-04). */}
          {(better > 0 || nextStep || actions) && (
            <div className={r.nextStep}>
              {better > 0 && (
                <a className={s.btn} href="#alts">
                  {better === 1 ? "See 1 better option" : `See ${better} better options`}
                </a>
              )}
              {nextStep}
              {actions}
            </div>
          )}
          {explain}
          {afterStatus}

          {/* Order (fix list 2026-11-28): verdict and reasons, options and where to buy, nutrition, then the rest. */}
          <BetterOptions snap={snap} show="options" impressionId={impressionId} />
          {/* Offers are joined after ranking: nothing in them can change the result above (C1). */}
          {buyable && <OffersSlot product={p} />}

          {/* Full width each: the label table needs the room when it is opened. */}
          <NutritionPanel product={p} generalText={generalLabel(snap.generalScore, p)} rules={rules} rated={a.status !== "not_assessed"} />
          <IngredientsPanel product={p} chips={snap.chips} />
          <BetterOptions snap={snap} show="tips" />
          <ProductFacts product={p} />
          {p.source === "off" && <OffAttribution href={p.sourceRef} checked={trustOf(p) === "pack_checked"} />}
          {p.source === "foodinfo" && <FoodinfoAttribution checked={trustOf(p) === "pack_checked"} />}
        </div>

        <aside className={s.splitAside} aria-label="About this result">
          <div className={s.card}>
            <p className={s.cardTitle}>Actions</p>
            <div className={r.actions}>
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
              <p className={s.cardTitle}>
                {done.have} of {done.total} fields
              </p>
              {/* Worked out for this product, naming what is missing (fix list 2026-11-28 P1-5). */}
              <p className={s.note}>{done.missing.length ? `Missing: ${done.missing.join(", ")}.` : "Name, brand, pack size, ingredients, full nutrition panel and category are all on record."}</p>
            </div>
          </div>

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
