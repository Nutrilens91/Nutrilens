import type { Assessment, Evidence, HealthNeeds, Product, RulesConfig } from "@nutrilens/rules";
import type { Tone } from "@nutrilens/ui";
import { countryName, TRUST_EXPLAINED } from "@/lib/catalogue-quality";
import { sourceBadge, trustOf, type CatalogueProduct, type IngredientChip } from "@/lib/catalogue-types";
import { ingredientChips, labelLines, matchLabel, oilTypes, toneForAssessment } from "@/lib/view";
import s from "./ui.module.css";

export function Pill({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return <span className={`${s.pill} ${s[tone]}`}>{children}</span>;
}

/** The personal (or general) verdict card. Used on private result pages only. */
export function StatusCard({ assessment }: { assessment: Assessment }) {
  const tone = toneForAssessment(assessment);
  const label = matchLabel(assessment);
  const scoreName = assessment.personal ? "Match score" : "General score";
  return (
    <section className={`${s.status} ${s[tone]}`} aria-labelledby="verdict">
      <div className={s.statusHead}>
        <div>
          <p className={s.statusKicker}>{assessment.personal ? "For your profile" : "General assessment"}</p>
          <h2 id="verdict" className={s.statusLabel}>
            {label}
          </h2>
        </div>
        {assessment.score !== null && (
          <p className={s.score}>
            <span className={s.scoreNum}>{assessment.score}%</span>
            <span className={s.scoreName}>{scoreName}</span>
          </p>
        )}
      </div>
      <EvidenceGroups evidence={assessment.evidence.filter((e) => e.code !== "data")} />
      {/* About the record, apart from the health verdict (Retest 1 N4, Retest 2). */}
      {assessment.evidence.some((e) => e.code === "data") && (
        <div className={s.note} role="note">
          <strong>About this record:</strong>
          <ul>
            {assessment.evidence
              .filter((e) => e.code === "data")
              .map((e) => (
                <li key={e.text}>{e.text}</li>
              ))}
          </ul>
        </div>
      )}
      {(assessment.status === "not_suitable" || assessment.status === "caution") && (
        <p className={s.note}>
          Always check the physical pack too: recipes change. NutriLens gives product information, not medical advice.{" "}
          <a href="/help/allergies">Living with a severe allergy</a>
        </p>
      )}
    </section>
  );
}

/** What lowers the score or the verdict, as against notes that don't (fix plan P4-10). */
const CONCERN: ReadonlySet<Evidence["code"]> = new Set(["allergen", "custom_avoid", "intolerance", "trace", "possible", "missing_blocking", "high", "capped", "ingredient", "data"]);
// (StatusCard shows "data" lines in their own "About this record" box; other callers keep them.)

/**
 * The reasons, in three groups, so a note never reads like a hidden warning (fix plan P4-10:
 * "Good match 88%" next to "Sugar is the second ingredient"): what counts against it (and is
 * in the verdict), what counts in its favour, and notes that didn't change the verdict.
 */
export function EvidenceGroups({ evidence }: { evidence: readonly Evidence[] }) {
  const against = evidence.filter((e) => CONCERN.has(e.code));
  const favour = evidence.filter((e) => e.code === "positive" || e.code === "clear");
  const notes = evidence.filter((e) => !CONCERN.has(e.code) && e.code !== "positive" && e.code !== "clear");
  return (
    <>
      {against.length > 0 && (
        <ul className={s.evidence} aria-label="What counts against it">
          {against.map((e) => (
            <li key={e.code + e.text}>{e.text}</li>
          ))}
        </ul>
      )}
      {favour.length > 0 && (
        <>
          <p className={s.note}>In its favour</p>
          <ul className={s.evidence}>
            {favour.map((e) => (
              <li key={e.code + e.text}>{e.text}</li>
            ))}
          </ul>
        </>
      )}
      {notes.length > 0 && (
        <>
          <p className={s.note}>Also worth knowing (already counted in the verdict above, or information only)</p>
          <ul className={s.evidence}>
            {notes.map((e) => (
              <li key={e.code + e.text}>{e.text}</li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

/** `rated={false}` for a kind of product NutriLens doesn't rate: the label values, without traffic lights. */
export function NutritionPanel({ product, generalText, rules, rated = true }: { product: Product & { notes?: string[]; unitGuessed?: boolean }; generalText: string; rules?: RulesConfig; rated?: boolean }) {
  const unit = product.kind === "drink" ? "ml" : "g";
  const { lines, serving } = labelLines(product, rules);
  return (
    <section className={s.card} aria-labelledby="nutrition">
      <h2 id="nutrition" className={s.cardTitle}>
        Nutrition
      </h2>
      {product.unitGuessed && (
        <p className={s.note}>
          <Pill tone="warn">Unit assumed</Pill> The label gives values per 100 g; NutriLens treats them as per 100 ml until staff confirm
          the unit.
        </p>
      )}
      {rated ? (
        <p className={s.note}>
          General rating: <strong>{generalText}</strong>. For anyone, not personalised. Fat, saturated fat, sugar and salt use
          UK FSA traffic-light thresholds; the calories band is a NutriLens guide.
        </p>
      ) : (
        <p className={s.note}>These are the values on the label. NutriLens doesn&apos;t rate this kind of product, so they are shown without traffic lights.</p>
      )}
      <table className={s.labelTable}>
        <thead>
          <tr>
            <th scope="col">
              <span className="visually-hidden">Nutrient</span>
            </th>
            <th scope="col">Per 100 {unit}</th>
            {serving && <th scope="col">Per {serving.label}</th>}
          </tr>
        </thead>
        <tbody>
          {lines.map((r) => (
            <tr key={r.key}>
              <th scope="row" className={r.sub ? s.labelSub : undefined}>
                {r.label}
              </th>
              <td>
                {r.per100} {rated && r.band && <Pill tone={r.band.tone}>{r.band.word}</Pill>}
              </td>
              {serving && <td>{r.perServing ?? "–"}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      <p className={s.note}>Sodium and salt: salt = sodium × 2.5 (1 g salt ≈ 400 mg sodium). &quot;Not on label&quot; means no value is on record; it is never counted as zero.</p>
      {product.notes?.map((n) => (
        <p key={n} className={s.note}>
          {n}
        </p>
      ))}
    </section>
  );
}

export function IngredientsPanel({ product, needs, chips, rules }: { product: Product; needs?: HealthNeeds; chips?: IngredientChip[]; rules?: RulesConfig }) {
  const list = chips ?? ingredientChips(product, needs ?? { conditions: [], sensitivities: [] }, rules);
  return (
    <section className={s.card} aria-labelledby="ingredients">
      <h2 id="ingredients" className={s.cardTitle}>
        Ingredients
      </h2>
      {/* Task list after Retest 4, A3: restored products without a list say what to do. */}
      {list.length === 0 && (
        <p className={s.lead}>
          <strong>Ingredients not on record: read the pack.</strong> Allergy and diet checks can&apos;t run without them.
        </p>
      )}
      <ul className={s.chips}>
        {list.map((c, i) => (
          <li key={`${i}-${c.name}`} className={c.conflict ? s.chipConflict : s.chip}>
            {c.name}
            {c.conflict && <span className="visually-hidden"> (conflicts with your profile)</span>}
          </li>
        ))}
      </ul>
      {oilTypes(product).length > 0 && (
        <p className={s.note}>
          <strong>Oils and fats:</strong> {oilTypes(product).join(", ")}.
        </p>
      )}
      {product.allergyAdvice && <p className={s.note}>{product.allergyAdvice}</p>}
      {product.mayContain && <p className={s.note}>{product.mayContain}</p>}
    </section>
  );
}

/** The one trust level every product shows (fix plan P0-07, P1-09). Hover or focus explains it. */
export function SourceBadge({ product }: { product: Pick<CatalogueProduct, "status" | "source" | "trust"> }) {
  const t = trustOf(product);
  const cls = t === "pack_checked" ? s.badgeVerified : t === "auto_checked" ? s.badgeOff : s.badgeUnverified;
  return (
    <span className={cls} title={TRUST_EXPLAINED[t]}>
      {sourceBadge(product)}
    </span>
  );
}

/**
 * Where the data comes from and how far to trust it, in one place (fix plan P0-07, P1-09,
 * P1-10, P2-15…P2-17): the trust level explained, the last-checked date, NAFDAC number, maker,
 * country of manufacture, marks on the pack and where it is sold.
 */
export function ProductFacts({ product }: { product: CatalogueProduct }) {
  const t = trustOf(product);
  const checked = product.lastCheckedAt ? new Date(product.lastCheckedAt) : null;
  const sold = product.countries ?? [];
  return (
    <section className={s.card} aria-labelledby="facts">
      <h2 id="facts" className={s.cardTitle}>
        About this product
      </h2>
      <details>
        <summary>
          <SourceBadge product={product} /> What does this mean?
        </summary>
        <p className={s.note}>{TRUST_EXPLAINED[t]}</p>
      </details>
      <dl className={s.rows}>
        <div className={s.row}>
          <dt>Data last checked</dt>
          <dd>{checked && !Number.isNaN(checked.getTime()) ? checked.toLocaleDateString("en-NG", { dateStyle: "medium" }) : "Not recorded"}</dd>
        </div>
        <div className={s.row}>
          <dt>NAFDAC number</dt>
          <dd>{product.nafdac ?? "Not on record"}</dd>
        </div>
        {/* Always shown, so a gap is visible (Retest 1 P2-17). */}
        <div className={s.row}>
          <dt>Made by</dt>
          <dd>{product.manufacturer ?? "Not on record"}</dd>
        </div>
        <div className={s.row}>
          <dt>Made in</dt>
          <dd>{product.madeIn ?? "Not on record"}</dd>
        </div>
        {(product.certifications ?? []).length > 0 && (
          <div className={s.row}>
            <dt>Marks on the pack</dt>
            <dd className={s.row3}>
              {(product.certifications ?? []).map((c) => (
                <Pill key={c} tone="good">
                  {c === "halal" ? "Halal certified" : c.charAt(0).toUpperCase() + c.slice(1)}
                </Pill>
              ))}
            </dd>
          </div>
        )}
        <div className={s.row}>
          <dt>Sold in Nigeria</dt>
          {/* The same rule as search and options (Retest 2 R2). */}
          <dd>
            {product.origin === "nigeria"
              ? "Yes (Nigerian barcode, NAFDAC number, Nigerian source or a reviewer's check)"
              : product.soldInNigeria
                ? "Listed as sold in Nigeria, but the record may be another country's recipe"
                : sold.length
                  ? `Not as far as we know (listed for ${sold.slice(0, 3).map(countryName).join(", ")})`
                  : "Not as far as we know"}
          </dd>
        </div>
      </dl>
      <p className={s.note}>Label changed or something wrong? Use &quot;Report a problem&quot;: reports go to a reviewer.</p>
    </section>
  );
}

/** Foodinfo attribution: shown wherever data imported from Foodinfo appears (licence terms). */
export function FoodinfoAttribution() {
  return (
    <p className={s.note}>
      Product data from{" "}
      <a href="https://hellofoodinfo.com" rel="noopener noreferrer" target="_blank">
        Foodinfo
      </a>
      , used under licence. Not yet checked by NutriLens; compare it with your pack.
    </p>
  );
}

/** Open Food Facts licence attribution (loophole D5). Shown wherever OFF data appears. */
export function OffAttribution({ href }: { href: string | null }) {
  return (
    <p className={s.note}>
      Product data from{" "}
      <a href={href ?? "https://world.openfoodfacts.org"} rel="noopener noreferrer" target="_blank">
        Open Food Facts
      </a>
      , available under the{" "}
      <a href="https://opendatacommons.org/licenses/odbl/1-0/" rel="noopener noreferrer" target="_blank">
        Open Database Licence
      </a>
      . Not yet checked by NutriLens; compare it with your pack.
    </p>
  );
}
