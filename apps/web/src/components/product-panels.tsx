import { ORIGIN_WARNING, type Assessment, type Evidence, type HealthNeeds, type Product, type RulesConfig } from "@nutrilens/rules";
import type { Tone } from "@nutrilens/ui";
import { countryName, TRUST_EXPLAINED } from "@/lib/catalogue-quality";
import { trustOf, type CatalogueProduct, type IngredientChip } from "@/lib/catalogue-types";
import { foodinfoImageUrl } from "@/lib/foodinfo-image";
import { compoundView, conflictNames, tidy } from "@/lib/ingredient-view";
import { ingredientChips, labelLines, matchLabel, oilTypes, toneForAssessment } from "@/lib/view";
import { ResultRow } from "./result-row";
import r from "./result.module.css";
import s from "./ui.module.css";

export function Pill({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return <span className={`${s.pill} ${s[tone]}`}>{children}</span>;
}

/** The personal (or general) verdict card. Used on private result pages only. */
export function StatusCard({
  assessment,
  packNote = true,
  shownAbove = [],
}: {
  assessment: Assessment;
  /** `false` when the page already says "check the pack" above (the allergy stop). */
  packNote?: boolean;
  /** Reasons the page already shows above this card (the allergy stop): not said a second time here. */
  shownAbove?: readonly Evidence[];
}) {
  const tone = toneForAssessment(assessment);
  const label = matchLabel(assessment);
  const above = (e: Evidence) => shownAbove.some((x) => x.code === e.code && x.text === e.text);
  // No Nigerian barcode or NAFDAC number: the warning comes before the score, and the score is
  // an estimate (fix list 2026-11-28 P1-2: UK Lucozade was "70% Moderate match" for a diabetic).
  const foreign = !!assessment.originUnconfirmed;
  const scoreName = `${assessment.personal ? "Match score" : "General score"}${foreign ? " (estimate)" : ""}`;
  const dataLines = assessment.evidence.filter((e) => e.code === "data" && !(foreign && e.text === ORIGIN_WARNING));
  // The verdict, then the reasons that decided it. Everything else is one tap away, so the
  // first screen answers "can I have this, and why" (UI review 2026-12-04).
  const reasons = assessment.evidence.filter((e) => e.code !== "data" && !above(e));
  const against = reasons.filter((e) => CONCERN.has(e.code));
  // With the deciding reasons already above, nothing "in its favour" leads a Not suitable card.
  const lead = against.length ? against : shownAbove.length ? [] : reasons.filter((e) => e.code === "positive" || e.code === "clear");
  const rest = reasons.filter((e) => !lead.includes(e));
  const more = rest.length + dataLines.length;
  const lede = verdictLede(assessment, label, against.length > 0);
  const moreFold = more > 0 && (
    <details className={r.fold}>
      <summary>More about this result ({more})</summary>
      <div className={r.foldBody}>
        <EvidenceGroups evidence={rest} />
        {/* About the record, apart from the health verdict (Retest 1 N4, Retest 2). */}
        {dataLines.length > 0 && (
          <div role="note">
            <p className={s.note}>About this record</p>
            <ul className={s.evidence}>
              {dataLines.map((e) => (
                <li key={e.text}>{e.text}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </details>
  );
  // The allergy stop at the top of the page is the verdict (owner, 2026-12-24: one verdict, not a
  // red box and then a second "Not suitable" card pointing back at it). What is left here is only
  // what else counts against the product, with no second heading, score or "not suitable" line.
  if (shownAbove.length > 0) {
    if (!against.length && !foreign) return moreFold || null;
    return (
      <section className={s.card} aria-labelledby="also-has">
        <h2 id="also-has" className={s.cardTitle}>
          {against.length ? "This product also has" : "About this result"}
        </h2>
        <EvidenceGroups evidence={against} />
        {foreign && (
          <p className={r.originWarning} role="note">
            <strong>Estimate: </strong>
            {ORIGIN_WARNING}
          </p>
        )}
        {moreFold}
      </section>
    );
  }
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
      {/* What the verdict means for this person, in one sentence, before the reasons (tester
          feedback 2026-12-23: say "based on your health profile…", don't just list findings). */}
      {lede && <p className={r.lede}>{lede}</p>}
      <EvidenceGroups evidence={lead} />
      {/* No proof of the Nigerian recipe: said with the score, after the verdict it qualifies. */}
      {foreign && (
        <p className={r.originWarning} role="note">
          <strong>Estimate: </strong>
          {ORIGIN_WARNING}
        </p>
      )}
      {moreFold}
      {packNote && (assessment.status === "not_suitable" || assessment.status === "caution") && (
        <p className={s.note}>
          Always check the physical pack too: recipes change. NutriLens gives product information, not medical advice.{" "}
          <a href="/help/allergies">Living with a severe allergy</a>
        </p>
      )}
    </section>
  );
}

/**
 * The verdict as a sentence about the person: their health profile first, then what the result
 * means for them. `reasons`: reasons that count against it follow in this card.
 */
export function verdictLede(a: Assessment, label: ReturnType<typeof matchLabel>, reasons: boolean, who?: string | null): React.ReactNode {
  const lede = ledeFor(a, label, reasons);
  // For someone the account shops for, the sentence names them.
  return who && typeof lede === "string" ? lede.replace(/\byour health profile\b/g, `${who}'s health profile`).replace(/\bfor you\b/g, `for ${who}`) : lede;
}

function ledeFor(a: Assessment, label: ReturnType<typeof matchLabel>, reasons: boolean): React.ReactNode {
  if (a.status === "not_assessed") return null;
  const why = reasons ? " Here is why:" : "";
  if (!a.personal) {
    const general =
      label === "Data under review"
        ? "NutriLens is checking this product's data, so there is no rating to rely on yet."
        : a.status === "insufficient"
          ? "There isn't enough information on record to rate this product."
          : "This is a general rating, the same for everyone.";
    return (
      <>
        {general} <a href="/profile#needs">Add your health needs</a> to have every product checked against your allergies and conditions.
      </>
    );
  }
  if (label === "Data under review") return "NutriLens is checking this product's data, so it can't be checked against your health profile yet. Read the pack.";
  if (a.status === "not_suitable") return `Based on your health profile, this product is not suitable for you.${why}`;
  if (a.status === "insufficient") return `There isn't enough information on record to check this product against your health profile.${why}`;
  if (a.status === "caution") return `Based on your health profile, take care with this product.${why}`;
  if (label === "Good match") return "Based on your health profile, this product is a good match for you.";
  if (label === "Moderate match") return `Based on your health profile, this product is a moderate match for you: fine now and then, but not the best choice.${why}`;
  return `Based on your health profile, this product is a poor match for you.${why}`;
}

/** What lowers the score or the verdict, as against notes that don't (fix plan P4-10). */
export const CONCERN: ReadonlySet<Evidence["code"]> = new Set(["allergen", "custom_avoid", "intolerance", "trace", "possible", "missing_blocking", "high", "capped", "ingredient", "data"]);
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
          <p className={s.note}>Also worth knowing (no further change to the verdict)</p>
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

/** Calories and the four nutrients with UK traffic-light thresholds, as they are named on the front of a pack. */
const LIGHTS = [
  ["energy_kcal", "Calories"],
  ["fat_g", "Fat"],
  ["saturates_g", "Saturated fat"],
  ["sugars_g", "Sugars"],
  ["salt_g", "Salt"],
] as const;

type LabelProduct = Product & { notes?: string[]; unitGuessed?: boolean };

/** The label worked out once, for the tiles and for the full table. */
function nutritionParts(product: LabelProduct, rules?: RulesConfig) {
  const unit = product.kind === "drink" ? "ml" : "g";
  const { lines, serving } = labelLines(product, rules);
  const lights = LIGHTS.flatMap(([key, name]) => {
    const l = lines.find((x) => x.key === key);
    return l?.band ? [{ key, name, value: l.per100, perServing: l.perServing, band: l.band }] : [];
  });
  // "one serving (40 g)" → "per serving": packs print both columns, and people read the one
  // nearest the front (Retest: 9.3 g sugar on the pack was per 40 g serving; we showed 23 g per 100 g).
  const servingPer = serving ? serving.label.replace(/^one\b/, "per") : "";
  const servingWord = servingPer.replace(/\s*\(.*$/, "");
  const smallPrint = [
    ...(serving && product.origin === "unconfirmed"
      ? ["The serving size comes from a record that may be from another country; packs sold in Nigeria can differ. Check the size on your pack."]
      : []),
    ...(product.notes ?? []),
  ];
  return { unit, lines, serving, lights, servingPer, servingWord, smallPrint };
}

function LightTiles({ lights, servingWord, short = false }: { lights: ReturnType<typeof nutritionParts>["lights"]; servingWord: string; short?: boolean }) {
  return (
    <ul className={short ? `${r.lights} ${r.lightsShort}` : r.lights}>
      {lights.map((l) => (
        <li key={l.key} className={`${r.light} ${s[l.band.tone]}`}>
          <span className={r.lightName}>{short && l.key === "saturates_g" ? "Sat. fat" : l.name}</span>
          <span className={l.value === "Not on label" ? r.lightBlank : r.lightValue}>{l.value}</span>
          {l.perServing && (
            <span className={r.lightServing}>
              {l.perServing} {servingWord}
            </span>
          )}
          <span className={r.lightBand}>{l.band.word}</span>
        </li>
      ))}
    </ul>
  );
}

function UnitGuessed() {
  return (
    <p className={s.note}>
      <Pill tone="warn">Unit assumed</Pill> The label gives values per 100 g; NutriLens treats them as per 100 ml until staff confirm
      the unit.
    </p>
  );
}

/** The tiles alone, for the result page: the whole label is in NutritionRow. */
export function NutritionCard({ product, rules, rated = true }: { product: LabelProduct; rules?: RulesConfig; rated?: boolean }) {
  const { unit, lines, lights, servingWord } = nutritionParts(product, rules);
  const known = lines.some((l) => l.per100 !== "Not on label");
  return (
    <section className={`${s.card} ${r.sized}`} aria-labelledby="nutrition">
      <div className={r.cardHead}>
        <h2 id="nutrition" className={s.cardTitle}>
          Nutrition
        </h2>
        {known && <span className={r.rowFact}>per 100 {unit}</span>}
      </div>
      {!known ? (
        <p>No nutrition label on record. Read the table on the pack.</p>
      ) : rated && lights.length > 0 ? (
        <LightTiles lights={lights} servingWord={servingWord} short />
      ) : (
        <p>The label values are under &ldquo;Nutrition label&rdquo;, without traffic lights: NutriLens can&apos;t rate them.</p>
      )}
      {product.unitGuessed && <UnitGuessed />}
    </section>
  );
}

/** The whole label as a row of the result page. */
export function NutritionRow({ product, rules, rated = true }: { product: LabelProduct; rules?: RulesConfig; rated?: boolean }) {
  const { lines, serving, unit } = nutritionParts(product, rules);
  const known = lines.some((l) => l.per100 !== "Not on label");
  return (
    <ResultRow title="Nutrition label" fact={!known ? "Not on record" : serving ? `Every value, per 100 ${unit} and per serving` : `Every value, per 100 ${unit}`}>
      {known && !serving && (
        <p className={s.note}>
          NutriLens has no serving size for this product, so compare with the per 100 {unit} column on the pack: its per-serving column shows
          different numbers.
        </p>
      )}
      <LabelBody product={product} rules={rules} rated={rated} />
    </ResultRow>
  );
}

/** `rated={false}` for a kind of product NutriLens doesn't rate: the label values, without traffic lights. */
export function NutritionPanel({ product, generalText, rules, rated = true }: { product: LabelProduct; generalText: string; rules?: RulesConfig; rated?: boolean }) {
  const { unit, serving, lights, servingPer, servingWord } = nutritionParts(product, rules);
  return (
    <section className={`${s.card} ${r.sized}`} aria-labelledby="nutrition">
      <h2 id="nutrition" className={s.cardTitle}>
        Nutrition
      </h2>
      {product.unitGuessed && <UnitGuessed />}
      {rated ? (
        <p className={s.note}>
          General rating: <strong>{generalText}</strong>. For anyone, not personalised. Fat, saturated fat, sugar and salt use
          UK FSA traffic-light thresholds; the calories band is a NutriLens guide.
        </p>
      ) : (
        <p className={s.note}>These are the values on the label. NutriLens doesn&apos;t rate this kind of product, so they are shown without traffic lights.</p>
      )}
      {rated && lights.length > 0 && (
        <>
          <p className={r.lightsCaption}>
            Per 100 {unit}
            {serving ? (
              <>; {servingPer} underneath. Compare with the same column on the pack.</>
            ) : (
              // No serving size on record: say so, or the tiles get compared with the pack's
              // per-serving column (23 g of sugar per 100 g against 9.3 g in a 40 g serving).
              <>
                , not per serving. NutriLens has no serving size for this product, so compare with the per 100 {unit} column on the
                pack: its per-serving column shows different numbers.
              </>
            )}
          </p>
          <LightTiles lights={lights} servingWord={servingWord} />
        </>
      )}
      {/* The whole label, one tap away: the tiles above carry what most people came for. */}
      <details className={r.fold}>
        <summary>Full nutrition label{serving ? ", with amounts per serving" : ""}</summary>
        <div className={r.foldBody}>
          <LabelBody product={product} rules={rules} rated={rated} />
        </div>
      </details>
    </section>
  );
}

function LabelBody({ product, rules, rated }: { product: LabelProduct; rules?: RulesConfig; rated: boolean }) {
  const { unit, lines, serving, lights, smallPrint } = nutritionParts(product, rules);
  return (
    <>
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
          {lines.map((l) => (
            <tr key={l.key}>
              <th scope="row" className={l.sub ? s.labelSub : undefined}>
                {l.label}
              </th>
              {/* The four traffic-light nutrients carry their band in the tiles above, once. */}
              <td className={l.per100 === "Not on label" ? s.labelBlank : undefined}>
                {l.per100} {rated && l.band && !lights.some((x) => x.key === l.key) && <Pill tone={l.band.tone}>{l.band.word}</Pill>}
              </td>
              {serving && <td className={l.perServing ? undefined : s.labelBlank}>{l.perServing ?? "–"}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      <p className={s.note}>&quot;Not on label&quot; means no value is on record; it is never counted as zero.</p>
      {/* The small print: how salt is worked out, and what the source says about this record.
          (Fix list 2026-11-28: Coca-Cola's 449 ml and Indomie's 60 g came from foreign records.) */}
          <p className={s.note}>Sodium and salt: salt = sodium × 2.5 (1 g salt ≈ 400 mg sodium).</p>
          {smallPrint.map((n) => (
            <p key={n} className={s.note}>
              {n}
            </p>
          ))}
    </>
  );
}

export function IngredientsPanel({ product, needs, chips, rules }: { product: Product; needs?: HealthNeeds; chips?: IngredientChip[]; rules?: RulesConfig }) {
  const list = chips ?? ingredientChips(product, needs ?? { conditions: [], sensitivities: [] }, rules);
  return (
    <section className={s.card} aria-labelledby="ingredients">
      <h2 id="ingredients" className={s.cardTitle}>
        Ingredients
      </h2>
      <IngredientsBody product={product} list={list} />
    </section>
  );
}

/**
 * The ingredients as a row of the result page. Open by itself when there is something to act on:
 * an ingredient that conflicts, a trace warning (`warn`), or no list at all.
 */
export function IngredientsRow({ product, chips, warn = false }: { product: Product; chips: IngredientChip[]; warn?: boolean }) {
  const hits = conflictNames(chips);
  const missing = chips.length === 0;
  const fact = missing ? "Not on record: read the pack" : hits.length ? `Conflicts: ${hits.slice(0, 3).join(", ")}${hits.length > 3 ? ` and ${hits.length - 3} more` : ""}` : `${chips.length} listed`;
  return (
    <ResultRow title="Ingredients" fact={fact} alert={missing || hits.length > 0} open={missing || hits.length > 0 || warn}>
      <IngredientsBody product={product} list={chips} />
    </ResultRow>
  );
}

/** The part of an ingredient that conflicts, marked where it stands. */
function Conflict({ children }: { children: React.ReactNode }) {
  return (
    <mark className={r.conflict}>
      {children}
      <span className="visually-hidden"> (conflicts with your profile)</span>
    </mark>
  );
}

function IngredientsBody({ product, list }: { product: Product; list: IngredientChip[] }) {
  return (
    <>
      {/* Task list after Retest 4, A3: restored products without a list say what to do. */}
      {list.length === 0 && (
        <p className={s.lead}>
          <strong>Ingredients not on record: read the pack.</strong> Allergy and diet checks can&apos;t run without them.
        </p>
      )}
      <ul className={s.chips}>
        {list.map((c, i) => {
          // A long ingredient made of others reads as a name over its parts, not as one big pill.
          const v = compoundView(c);
          return v ? (
            <li key={`${i}-${c.name}`} className={r.compound}>
              <strong>{v.conflict ? <Conflict>{v.name}</Conflict> : v.name}</strong>
              <span>{v.pieces.map((p, n) => (p.conflict ? <Conflict key={n}>{p.text}</Conflict> : p.text))}</span>
            </li>
          ) : (
            <li key={`${i}-${c.name}`} className={c.conflict ? s.chipConflict : s.chip}>
              {tidy(c.name, true)}
              {c.conflict && <span className="visually-hidden"> (conflicts with your profile)</span>}
            </li>
          );
        })}
      </ul>
      {oilTypes(product).length > 0 && (
        <p className={s.note}>
          <strong>Oils and fats:</strong> {oilTypes(product).join(", ")}.
        </p>
      )}
      {/* Allergy wording is read, not skimmed: body size, not small print. */}
      {product.allergyAdvice && <p className={r.advice}>{product.allergyAdvice}</p>}
      {product.mayContain && <p className={r.advice}>{product.mayContain}</p>}
    </>
  );
}

/**
 * No badges on products (owner's decision, 2026-12-24): where the data comes from is said once, in
 * a sentence, inside this fold.
 * Where the data comes from and how far to trust it, in one place (fix plan P0-07, P1-09,
 * P1-10, P2-15…P2-17): the trust level explained, the last-checked date, NAFDAC number, maker,
 * country of manufacture, marks on the pack and where it is sold.
 */
export function ProductFacts({ product }: { product: CatalogueProduct }) {
  return (
    <details className={`${s.card} ${r.sized} ${r.fold} ${r.foldCard}`}>
      <summary>
        <h2 id="facts" className={s.cardTitle}>
          About this product
        </h2>
      </summary>
      <div className={r.foldBody}>
        <ProductFactsBody product={product} />
      </div>
    </details>
  );
}

export function ProductFactsBody({ product }: { product: CatalogueProduct }) {
  const t = trustOf(product);
  const checked = product.lastCheckedAt ? new Date(product.lastCheckedAt) : null;
  const sold = product.countries ?? [];
  return (
    <>
      <p className={s.note}>{TRUST_EXPLAINED[t]}</p>
      <dl className={r.facts}>
        {product.description && (
          <div className={`${r.fact} ${r.factWide}`}>
            <dt>What it is</dt>
            <dd>{product.description}</dd>
          </div>
        )}
        <div className={r.fact}>
          <dt>Data last checked</dt>
          <dd>{checked && !Number.isNaN(checked.getTime()) ? checked.toLocaleDateString("en-NG", { dateStyle: "medium" }) : "Not recorded"}</dd>
        </div>
        <div className={r.fact}>
          <dt>NAFDAC number</dt>
          <dd>{product.nafdac ?? "Not on record"}</dd>
        </div>
        {/* Always shown, so a gap is visible (Retest 1 P2-17). */}
        <div className={r.fact}>
          <dt>Made by</dt>
          <dd>{product.manufacturer ?? "Not on record"}</dd>
        </div>
        <div className={r.fact}>
          <dt>Made in</dt>
          <dd>{product.madeIn ?? "Not on record"}</dd>
        </div>
        {(product.certifications ?? []).length > 0 && (
          <div className={`${r.fact} ${r.factWide}`}>
            <dt>Marks on the pack</dt>
            <dd className={r.factMarks}>
              {(product.certifications ?? []).map((c) => (
                <Pill key={c} tone="good">
                  {c === "halal" ? "Halal certified" : c.charAt(0).toUpperCase() + c.slice(1)}
                </Pill>
              ))}
            </dd>
          </div>
        )}
        <div className={`${r.fact} ${r.factWide}`}>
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
    </>
  );
}

/**
 * The page header: the pack picture (Foodinfo gives one for products imported from it) beside
 * the name, with brand, pack size and category under it. `children` go under those (badges).
 */
export function ProductHero({
  product,
  children,
}: {
  product: Pick<CatalogueProduct, "imageUrl" | "name" | "source" | "brand" | "packSize" | "kind" | "categoryName">;
  children?: React.ReactNode;
}) {
  const src = product.source === "foodinfo" ? foodinfoImageUrl(product.imageUrl) : null;
  const unit = product.kind === "drink" ? "ml" : "g";
  return (
    <header className={src ? r.hero : r.heroPlain}>
      {src && (
        // Plain <img>: the picture stays on Foodinfo's host (allowed in the CSP), not our image optimiser.
        // eslint-disable-next-line @next/next/no-img-element
        <img className={r.heroPic} src={src} alt={`Pack of ${product.name}`} width={148} height={148} decoding="async" referrerPolicy="no-referrer" />
      )}
      <div className={r.heroText}>
        {/* The brand reads with the name ("Coca-Cola" over "Original Taste"), not as small print under it. */}
        <div>
          {product.brand && <p className={r.heroBrand}>{product.brand}</p>}
          <h1 className={s.h1}>{product.name}</h1>
        </div>
        <p className={r.heroMeta}>
          {product.packSize ? `${product.packSize} ${unit} · ` : ""}
          {product.categoryName}
        </p>
        {children}
      </div>
    </header>
  );
}

/** The pack picture in a list of results, or the product's initial when there is none on record. */
export function ResultThumb({ name, src }: { name: string; src: string | null }) {
  if (src)
    // Plain <img>: the picture stays on Foodinfo's host (allowed in the CSP). Decorative: the name is beside it.
    // eslint-disable-next-line @next/next/no-img-element
    return <img className={s.thumb} src={src} alt="" width={56} height={56} loading="lazy" decoding="async" referrerPolicy="no-referrer" />;
  return (
    <span className={s.thumbBlank} aria-hidden="true">
      {(name.trim()[0] ?? "?").toUpperCase()}
    </span>
  );
}

/**
 * The last sentence of an attribution. It follows the trust badge (live check 2026-12-10: pages
 * badged "Checked against pack" still ended "Not yet checked by NutriLens").
 */
const checkedLine = (checked: boolean) =>
  checked ? "Checked against the pack by NutriLens. Recipes change, so still compare it with your pack." : "Not yet checked by NutriLens; compare it with your pack.";

/** Foodinfo attribution: shown wherever data imported from Foodinfo appears (licence terms). */
export function FoodinfoAttribution({ checked = false }: { checked?: boolean }) {
  return (
    <p className={s.note}>
      Product data from{" "}
      <a href="https://hellofoodinfo.com" rel="noopener noreferrer" target="_blank">
        Foodinfo
      </a>
      , used under licence, pack picture included: your pack may look different. {checkedLine(checked)}
    </p>
  );
}

/** Open Food Facts licence attribution (loophole D5). Shown wherever OFF data appears. */
export function OffAttribution({ href, checked = false }: { href: string | null; checked?: boolean }) {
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
      . {checkedLine(checked)}
    </p>
  );
}
