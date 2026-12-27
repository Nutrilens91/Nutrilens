import type { Metadata } from "next";
import Link from "next/link";
import { generalLabel } from "@nutrilens/rules";
import { matchLabel } from "@nutrilens/rules";
import { ExplainSection } from "@/components/ai-explanation";
import { ProductEstimate } from "@/components/estimate";
import { needsEstimate } from "@/lib/estimate";
import { typicalFor } from "@/server/estimates";
import { researchOn, researchProduct } from "@/server/product-research";
import { DayFitCard } from "@/components/day-fit";
import r from "@/components/result.module.css";
import f from "@/components/forms.module.css";
import { IngredientsPanel, NutritionPanel, StatusCard } from "@/components/product-panels";
import s from "@/components/ui.module.css";
import { config } from "@/server/config";
import { getMyNeeds } from "@/server/dal";
import { explainInput } from "@/server/explain";
import { logsFromLastHours } from "@/server/food-tracking";
import { dayContext } from "@/server/personal-context";
import { assessLabel, checkHref, fieldsFrom, lowFrom, possibleMatches, provisionalProduct, type CheckField, type CheckFields } from "@/server/label-check";
import { getActiveRules } from "@/server/rules-store";
import { requireOnboarded } from "@/server/session";

export const metadata: Metadata = { title: "Label check", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const TEXT: { field: CheckField; label: string; hint?: string; long?: boolean; numeric?: boolean }[] = [
  { field: "name", label: "Product name" },
  { field: "brand", label: "Brand" },
  { field: "packSize", label: "Pack size (g or ml)", numeric: true },
  { field: "ingredientsText", label: "Ingredients", hint: "Word for word, with any “Allergy advice” or “Contains” line.", long: true },
  { field: "mayContain", label: "“May contain” statement", hint: "Leave empty if the pack has none." },
  { field: "servingSize", label: "Serving size (g or ml)", numeric: true },
];

const NUTRIENTS: { field: CheckField; label: string }[] = [
  { field: "energyKcal", label: "Energy (kcal)" },
  { field: "energyKj", label: "Energy (kJ)" },
  { field: "fat", label: "Fat (g)" },
  { field: "saturates", label: "Saturated fat (g)" },
  { field: "sugars", label: "Sugars (g)" },
  { field: "salt", label: "Salt (g)" },
  { field: "sodium", label: "Sodium (g)" },
  { field: "carbs", label: "Carbohydrate (g)" },
  { field: "protein", label: "Protein (g)" },
  { field: "fibre", label: "Fibre (g)" },
];

/**
 * Check a product from its label (label-check.ts), step 2: what was read, for the person to
 * check, and the result. The fields travel in the address, so this page stores nothing and a
 * correction is just the form sent again. While the AI wasn't sure of a value, the verdict
 * waits until the person has looked at it (blueprint §4.4: never silently turn uncertain
 * reading into facts).
 */
export default async function LabelCheckResultPage({ searchParams }: Props) {
  const session = await requireOnboarded();
  const sp = await searchParams;
  const fields = fieldsFrom(sp);
  const low = lowFrom(sp);
  const aiRead = sp.read === "1";
  const nothingRead = sp.read === "0";
  const empty = Object.keys(fields).length === 0;
  const built = empty ? null : provisionalProduct(fields);
  const showResult = !!built?.ok && low.length === 0;

  const [needs, rules, matches] = await Promise.all([getMyNeeds(session), getActiveRules(), possibleMatches(fields)]);
  const check = built?.ok && showResult ? await assessLabel(built.product, needs) : null;
  // The barcode that wasn't found, when this check started from a scan: kept for "Add this product".
  const barcode = typeof sp.barcode === "string" && /^\d{8,14}$/.test(sp.barcode) ? sp.barcode : "";
  // "For you, today", as on every other result. A label check isn't stored, so it can't be logged from here.
  const rated = !!check && (check.assessment.status === "scored" || check.assessment.status === "caution") && !check.assessment.underReview;
  const day = check && rated ? dayContext(check.product, needs, await logsFromLastHours(session, 36)) : null;

  // A label with too little on it still gets a rating, estimated from the product's name.
  const estimated = !!check && needsEstimate(check.assessment);
  const typical = estimated ? await typicalFor(check!.product) : null;
  const research = estimated && fields.name && researchOn() ? researchProduct(session.userId, { name: fields.name, brand: fields.brand ?? null, barcode: barcode || null }) : null;

  const form = (
    <CheckForm fields={fields} low={low} aiRead={aiRead} barcode={barcode} errors={built && !built.ok ? built.errors : []} />
  );

  return (
    <div className={s.page}>
      <p className={s.kicker}>Label check</p>
      <h1 className={s.h1}>{fields.name || (empty ? "Type the label" : "Product from your photo")}</h1>

      {nothingRead && config.ocrProvider !== "none" && (
        <p className={f.notice} role="status">
          We couldn&apos;t read the label in those photos. Type what it says below, or <Link href="/scan/label">try clearer photos</Link>.
        </p>
      )}

      {matches.length > 0 && (
        <section className={s.card} aria-labelledby="matches-h">
          <h2 id="matches-h" className={s.cardTitle}>
            Is it one of these?
          </h2>
          <p className={s.note}>NutriLens already has products with a similar name. Their records may have been checked against the pack.</p>
          <ul>
            {matches.map((m) => (
              <li key={m.id}>
                <Link href={`/result/${m.id}`}>
                  {m.brand} {m.name}
                  {m.packSize ? ` (${m.packSize} ${m.kind === "drink" ? "ml" : "g"})` : ""}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {check ? (
        <>
          {day ? (
            <>
              {check.assessment.status === "caution" && <StatusCard assessment={check.assessment} />}
              <DayFitCard ctx={day} poor={matchLabel(check.assessment) === "Poor match"} caution={check.assessment.status === "caution"} />
              {check.assessment.status === "scored" && (
                <details className={r.fold} open={(check.assessment.flags?.length ?? 0) > 0}>
                  <summary>
                    How it rates per 100 {check.product.kind === "drink" ? "ml" : "g"}: {matchLabel(check.assessment)}
                    {check.assessment.score !== null ? ` (${check.assessment.score}%)` : ""}
                  </summary>
                  <StatusCard assessment={check.assessment} packNote={false} />
                </details>
              )}
            </>
          ) : estimated ? (
            <>
              <ProductEstimate product={check.product} base={check.assessment} typical={typical} research={research} needs={needs} rules={rules} />
              <details className={r.fold}>
                <summary>What the label reading is missing</summary>
                <StatusCard assessment={check.assessment} packNote={false} />
              </details>
            </>
          ) : (
            <StatusCard assessment={check.assessment} />
          )}
          <ExplainSection
            input={explainInput(check.product, check.assessment, check.generalScore)}
            requested={sp.explain === "1"}
            href={`${checkHref(fields, [], { read: aiRead ? "1" : "0", explain: "1", ...(barcode ? { barcode } : {}) })}#explain`}
          />
          <div className={s.cardGrid2}>
            <NutritionPanel
              product={check.product}
              generalText={generalLabel(check.generalScore, check.product)}
              rules={rules}
              rated={check.assessment.status !== "not_assessed"}
            />
            <IngredientsPanel product={check.product} chips={check.chips} />
          </div>
          <details className={s.card}>
            <summary>Fix what was read</summary>
            {form}
          </details>
          <section className={s.card} aria-labelledby="add-h">
            <h2 id="add-h" className={s.cardTitle}>
              Not in NutriLens yet?
            </h2>
            <p className={s.note}>
              This check isn&apos;t saved. Add the product so a reviewer can check it against the pack and everyone can scan it. You&apos;ll be
              asked for the photos again, because the ones you used here were deleted.
            </p>
            <p>
              <Link className={s.btnSecondary} href={barcode ? `/submit?barcode=${barcode}` : "/submit"}>
                Add this product
              </Link>
            </p>
          </section>
          <p className={s.note}>
            Checked just now with <Link href="/rules">rules version {check.rulesVersion}</Link>, from the label as read. Product information, not
            medical advice.
          </p>
        </>
      ) : (
        <section className={s.card} aria-labelledby="check-h">
          <h2 id="check-h" className={s.cardTitle}>
            {low.length ? "Check these values first" : empty ? "What does the label say?" : "Check what was read"}
          </h2>
          {low.length > 0 && (
            <p className={s.note}>
              The AI wasn&apos;t sure about the marked values. Compare them with the pack, fix anything wrong, then see your result.
            </p>
          )}
          {form}
        </section>
      )}
    </div>
  );
}

function CheckForm({ fields, low, aiRead, errors, barcode }: { fields: CheckFields; low: readonly string[]; aiRead: boolean; errors: string[]; barcode: string }) {
  const unsure = (k: CheckField) => low.includes(k);
  // With values the AI wasn't sure of, only those are asked about; the rest of what was read is
  // one tap away and is sent along as it is (personal nutrition AI plan, 2026-12-23).
  const focus = low.length > 0 && errors.length === 0;
  const basisUnsure = unsure("basis");
  const field = (x: (typeof TEXT)[number]) => (
    <Field key={x.field} field={x.field} label={x.label} hint={x.hint} long={x.long} numeric={x.numeric} value={fields[x.field] ?? ""} unsure={unsure(x.field)} />
  );
  const nutrient = (x: (typeof NUTRIENTS)[number]) => <Field key={x.field} field={x.field} label={x.label} numeric value={fields[x.field] ?? ""} unsure={unsure(x.field)} />;
  const kindSelect = (
    <label className={f.field}>
      Food or drink
      <select className={f.input} name="kind" defaultValue={fields.kind === "drink" || (!fields.kind && fields.basis === "100ml") ? "drink" : "food"}>
        <option value="food">Food</option>
        <option value="drink">Drink</option>
      </select>
    </label>
  );
  const basisSelect = (
    <label className={f.field}>
      The nutrition values are per
      <select className={f.input} name="basis" defaultValue={fields.basis === "100ml" || fields.basis === "serving" ? fields.basis : "100g"}>
        <option value="100g">100 g</option>
        <option value="100ml">100 ml</option>
        <option value="serving">serving</option>
      </select>
      {basisUnsure && <span className={f.hint}>Check this against the pack: the AI wasn&apos;t sure.</span>}
    </label>
  );
  if (focus)
    return (
      <form className={f.form} method="get" action="/scan/label/check">
        {aiRead && <input type="hidden" name="read" value="1" />}
        {barcode && <input type="hidden" name="barcode" value={barcode} />}
        {TEXT.filter((x) => unsure(x.field)).map(field)}
        {basisUnsure && basisSelect}
        {NUTRIENTS.filter((x) => unsure(x.field)).map(nutrient)}
        <details className={s.card}>
          <summary>Everything else that was read</summary>
          <div className={f.form}>
            {kindSelect}
            {TEXT.filter((x) => !unsure(x.field)).map(field)}
            {!basisUnsure && basisSelect}
            {NUTRIENTS.filter((x) => !unsure(x.field)).map(nutrient)}
          </div>
        </details>
        <button className={s.btn} type="submit">
          See my result
        </button>
      </form>
    );
  const basis = fields.basis === "100ml" || fields.basis === "serving" ? fields.basis : "100g";
  const kind = fields.kind === "drink" || (!fields.kind && fields.basis === "100ml") ? "drink" : "food";
  return (
    // GET: the corrected fields become the page's address; nothing is stored.
    <form className={f.form} method="get" action="/scan/label/check">
      {aiRead && <input type="hidden" name="read" value="1" />}
      {barcode && <input type="hidden" name="barcode" value={barcode} />}
      {errors.length > 0 && (
        <div role="alert" className={f.error}>
          <ul>
            {errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </div>
      )}
      <label className={f.field}>
        Food or drink
        <select className={f.input} name="kind" defaultValue={kind}>
          <option value="food">Food</option>
          <option value="drink">Drink</option>
        </select>
      </label>
      {TEXT.map(({ field, label, hint, long, numeric }) => (
        <Field key={field} field={field} label={label} hint={hint} long={long} numeric={numeric} value={fields[field] ?? ""} unsure={unsure(field)} />
      ))}
      <label className={f.field}>
        The nutrition values are per
        <select className={f.input} name="basis" defaultValue={basis}>
          <option value="100g">100 g</option>
          <option value="100ml">100 ml</option>
          <option value="serving">serving</option>
        </select>
        {unsure("basis") && <span className={f.hint}>Check this against the pack: the AI wasn&apos;t sure.</span>}
      </label>
      {NUTRIENTS.map(({ field, label }) => (
        <Field key={field} field={field} label={label} numeric value={fields[field] ?? ""} unsure={unsure(field)} />
      ))}
      <button className={s.btn} type="submit">
        See my result
      </button>
    </form>
  );
}

function Field({
  field,
  label,
  hint,
  long,
  numeric,
  value,
  unsure,
}: {
  field: CheckField;
  label: string;
  hint?: string;
  long?: boolean;
  numeric?: boolean;
  value: string;
  unsure: boolean;
}) {
  return (
    <label className={f.field}>
      {unsure ? `${label} (check this)` : label}
      {long ? (
        <textarea className={f.input} name={field} defaultValue={value} rows={5} maxLength={4000} aria-invalid={unsure || undefined} />
      ) : (
        <input
          className={f.input}
          name={field}
          defaultValue={value}
          maxLength={numeric ? 12 : 200}
          inputMode={numeric ? "decimal" : undefined}
          aria-invalid={unsure || undefined}
          autoComplete="off"
        />
      )}
      {unsure && <span className={f.hint}>The AI wasn&apos;t sure about this one. Compare it with the pack.</span>}
      {hint && !unsure && <span className={f.hint}>{hint}</span>}
    </label>
  );
}
