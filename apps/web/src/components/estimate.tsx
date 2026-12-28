import { Suspense } from "react";
import type { Assessment, HealthNeeds, RulesConfig } from "@nutrilens/rules";
import { assess } from "@nutrilens/rules";
import { aboutPerson } from "@/lib/about-person";
import type { CatalogueProduct } from "@/lib/catalogue-types";
import { estimateRating, estimateSource, webWarnings, type Estimate, type Research, type Typical } from "@/lib/estimate";
import { unlistedByName } from "@/server/estimates";
import { ResultRow } from "./result-row";
import r from "./result.module.css";
import s from "./ui.module.css";

/**
 * Estimated ratings (lib/estimate.ts) and what the web says about a product
 * (server/product-research.ts). The search takes some seconds the first time a product is opened,
 * so what can be said without it is shown at once and replaced when the search is back.
 */

interface Common {
  needs: HealthNeeds;
  rules: RulesConfig;
  /** The first name of the person this is for; null for the account holder. */
  who?: string | null;
  /** What the result page adds to the end of the card: its next steps and small print. */
  footer?: React.ReactNode;
}

function Sources({ research }: { research: Research }) {
  const day = new Date(research.at).toLocaleDateString("en-NG", { day: "numeric", month: "long", year: "numeric" });
  return (
    <>
      {research.sources.length > 0 && (
        <div>
          <p className={s.note}>Pages used:</p>
          <ul className={s.evidence}>
            {research.sources.map((x) => (
              <li key={x.url}>
                <a href={x.url} rel="noopener noreferrer nofollow" target="_blank">
                  {x.title}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className={s.note}>
        {research.sources.length ? "Searched the web and read by AI" : "Written by AI"} on {day}. It can be wrong or out of date, so the pack always comes first. Only the
        product was looked up, never anything about you.
      </p>
    </>
  );
}

function Notice({ research }: { research: Research }) {
  if (!research.notice) return null;
  return (
    <p role="note">
      <strong>Reported online: </strong>
      {research.notice.text}{" "}
      <a href={research.notice.url} rel="noopener noreferrer nofollow" target="_blank">
        Read the notice
      </a>
    </p>
  );
}

export function EstimateCard({ estimate: e, typical, research, who, searching = false, footer }: { estimate: Estimate; typical: Typical | null; research: Research | null; who?: string | null; searching?: boolean; footer?: React.ReactNode }) {
  const reasons = who ? e.reasons.map((t) => aboutPerson(t, who)) : e.reasons;
  return (
    <section className={`${s.status} ${s[e.tone]}`} aria-labelledby="estimate-verdict" data-estimate={e.label}>
      <div className={s.statusHead}>
        <div>
          <p className={s.statusKicker}>Estimated rating{who ? ` for ${who}` : ""}</p>
          <h2 id="estimate-verdict" className={s.statusLabel}>
            {e.label}
          </h2>
        </div>
        {e.score !== null && (
          <p className={s.score}>
            <span className={s.scoreNum}>{e.score}%</span>
            <span className={s.scoreName}>Estimate</span>
          </p>
        )}
      </div>
      <p>
        {estimateSource(e, typical)} NutriLens has limited information on this product, so treat this as a guide.
      </p>
      {reasons.length > 0 && (
        <ul className={s.evidence}>
          {reasons.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      )}
      {searching && (
        <p className={s.note} role="status">
          Searching the web for this product. This rating updates in a moment…
        </p>
      )}
      {research?.found && (
        <>
          <Notice research={research} />
          {(research.ingredientsText || research.contains) && (
            <details>
              <summary>{research.basis === "product" ? "Ingredients found online" : "Usual ingredients of products like this"}</summary>
              {research.ingredientsText && <p>{research.ingredientsText}</p>}
              {research.contains && <p>Allergens named: {research.contains}</p>}
              {research.mayContain && <p>May contain: {research.mayContain}</p>}
            </details>
          )}
          <details className={r.fold}>
            <summary>What we found online</summary>
            <div className={r.foldBody}>
              {research.about && <p>{research.about}</p>}
              <Sources research={research} />
            </div>
          </details>
        </>
      )}
      {footer}
    </section>
  );
}

/** The estimated rating of a product whose record is too thin to rate. */
export function ProductEstimate({ product, base, typical, research, ...c }: Common & { product: CatalogueProduct; base: Assessment; typical: Typical | null; research: Promise<Research | null> | null }) {
  const now = <EstimateCard estimate={estimateRating(product, base, c.needs, c.rules, null, typical)} typical={typical} research={null} who={c.who} searching={!!research} footer={c.footer} />;
  if (!research) return now;
  return (
    <Suspense fallback={now}>
      <WithResearch product={product} base={base} typical={typical} research={research} {...c} />
    </Suspense>
  );
}

async function WithResearch({ product, base, typical, research, needs, rules, who, footer }: Common & { product: CatalogueProduct; base: Assessment; typical: Typical | null; research: Promise<Research | null> }) {
  const found = await research;
  return <EstimateCard estimate={estimateRating(product, base, needs, rules, found, typical)} typical={typical} research={found} who={who} footer={footer} />;
}

/** The estimated rating of a product NutriLens has no record of, by its name or its barcode. */
export function UnlistedEstimate({ name, first, research, ...c }: Common & { name: string | null; first: { product: CatalogueProduct; typical: Typical | null }; research: Promise<Research | null> }) {
  const base = assess(first.product, c.needs, c.rules);
  // With only a barcode there is nothing to rate until the search says what it is.
  const now = name ? (
    <EstimateCard estimate={estimateRating(first.product, base, c.needs, c.rules, null, first.typical)} typical={first.typical} research={null} who={c.who} searching />
  ) : (
    <section className={s.card}>
      <p role="status">Searching the web for this barcode…</p>
    </section>
  );
  return (
    <Suspense fallback={now}>
      <UnlistedFound name={name} research={research} {...c} />
    </Suspense>
  );
}

async function UnlistedFound({ name, research, needs, rules, who }: Common & { name: string | null; research: Promise<Research | null> }) {
  const r = await research;
  const { product, typical } = await unlistedByName(name, r);
  const base = assess(product, needs, rules);
  const title = [r?.brand, r?.name].filter(Boolean).join(" ");
  return (
    <>
      {!name && (
        <p className={s.lead}>
          {r?.found && title ? (
            <>
              This looks like <strong>{title}</strong>. If it isn&apos;t, type the name on the pack below.
            </>
          ) : (
            "We couldn't tell what this product is from its barcode. Type the name on the pack below for a better estimate."
          )}
        </p>
      )}
      <EstimateCard estimate={estimateRating(product, base, needs, rules, r, typical)} typical={typical} research={r} who={who} />
    </>
  );
}

type WebProps = Common & { product: CatalogueProduct; base: Assessment; research: Promise<Research | null> };

/**
 * For a product that has a rating, what the web adds to it: only ever a warning or background; the
 * rating stays. The warnings sit inside the verdict card and are never folded.
 */
export function WebAlert(props: WebProps) {
  return (
    <Suspense
      fallback={
        <p className={s.note} role="status">
          Checking the web for warnings about this product…
        </p>
      }
    >
      <WebWarnings {...props} />
    </Suspense>
  );
}

async function WebWarnings({ product, base, research, needs, rules, who }: WebProps) {
  const found = await research;
  if (!found?.found || found.basis !== "product") return null;
  const warnings = webWarnings(product, base, needs, rules, found).map((t) => (who ? aboutPerson(t, who) : t));
  if (!warnings.length && !found.notice) return null;
  return (
    <div className={r.inset}>
      {warnings.length > 0 && (
        <div role="alert">
          <p>
            <strong>Check the pack before you have this.</strong> The web mentions something our record doesn&apos;t:
          </p>
          <ul className={s.evidence}>
            {warnings.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
      )}
      <Notice research={found} />
    </div>
  );
}

/** The background and its sources, as a row of the result page. Nothing until (and unless) there is some. */
export function WebRow({ research }: { research: Promise<Research | null> }) {
  return (
    <Suspense fallback={null}>
      <WebBackground research={research} />
    </Suspense>
  );
}

async function WebBackground({ research }: { research: Promise<Research | null> }) {
  const found = await research;
  if (!found?.found || found.basis !== "product") return null;
  return (
    <ResultRow title="Latest from the web" fact="What we found, and the pages used">
      {found.about && <p>{found.about}</p>}
      <Sources research={found} />
    </ResultRow>
  );
}
