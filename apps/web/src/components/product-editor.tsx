"use client";

import { useActionState } from "react";
import type { EditorState } from "@/app/(private)/admin/actions";
import { EDITOR_SECTIONS } from "@/lib/editor-sections";
import { EXTRA_FIELDS } from "@/lib/product-form";
import e from "./editor.module.css";
import f from "./forms.module.css";
import s from "./ui.module.css";

/**
 * Catalogue editor form (A3). Enter values exactly as printed on the label; the server
 * converts kJ, sodium and per-serving values (H13/H14) and flags implausible panels (D2).
 * Keeps what you typed when there are errors.
 *
 * Laid out in the order of the pack: what it is, ingredients, the nutrition table, the small
 * print, then the checks and Save. Hints sit outside their labels (aria-describedby), so each
 * field's label is its short name only.
 */

/** In the order a label prints them; `sub` rows are the "of which" lines. */
const NUTRIENTS: [name: string, label: string, sub?: boolean][] = [
  ["energyKcal", "Energy (kcal)"],
  ["energyKj", "Energy (kJ)"],
  ["fat", "Fat (g)"],
  ["saturates", "Saturated fat (g)", true],
  ["carbs", "Carbohydrate (g)"],
  ["sugars", "Sugars (g)", true],
  ["fibre", "Fibre (g)"],
  ["protein", "Protein (g)"],
  ["salt", "Salt (g)"],
  ["sodium", "Sodium (g)"],
];

function Section({
  n,
  heading: H,
  lead,
  children,
}: {
  n: number;
  heading: "h2" | "h3";
  lead?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { id, title } = EDITOR_SECTIONS[n - 1]!;
  return (
    <section className={e.section} aria-labelledby={`${id}-h`} id={id}>
      <div className={e.sectionHead}>
        <H className={e.sectionTitle} id={`${id}-h`}>
          <span className={e.sectionNum} aria-hidden="true">
            {n}
          </span>
          {title}
        </H>
        {lead && <p className={e.sectionLead}>{lead}</p>}
      </div>
      {children}
    </section>
  );
}

/** A text field with its hint outside the label. */
function Text({
  name,
  label,
  hint,
  wrap,
  className,
  ...input
}: { name: string; label: string; hint?: React.ReactNode; wrap?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  const id = `pe-f-${name}`;
  return (
    <div className={wrap ? `${f.field} ${wrap}` : f.field}>
      <label htmlFor={id}>{label}</label>
      <input id={id} name={name} className={className ? `${f.input} ${className}` : f.input} aria-describedby={hint ? `${id}-hint` : undefined} {...input} />
      {hint && (
        <span className={f.hint} id={`${id}-hint`}>
          {hint}
        </span>
      )}
    </div>
  );
}

export function ProductEditor({
  action,
  categories,
  initial,
  productId,
  baseVersionId,
  barcodeLocked,
  verified,
  selfApprove = false,
  standalone = false,
}: {
  action: (prev: EditorState, form: FormData) => Promise<EditorState>;
  categories: { id: string; name: string; kind: string }[];
  initial: Record<string, string>;
  productId?: string;
  baseVersionId?: string | null;
  barcodeLocked?: string | null;
  verified?: boolean;
  /** F1: an admin with REQUIRE_SECOND_REVIEW off may publish their own change now, with a reason. */
  selfApprove?: boolean;
  /** The editor is the page (New product): its own glass sheet, with second-level headings. */
  standalone?: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, { errors: [], values: initial, attempt: 0 });
  const v = state.values;
  const heading = standalone ? "h2" : "h3";
  const FinishHeading = heading;
  return (
    <form action={formAction} className={standalone ? `${e.form} ${e.sheet}` : e.form} key={state.attempt}>
      {state.errors.length > 0 && (
        <div role="alert" className={`${f.error} ${e.errors}`}>
          <ul>
            {state.errors.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </div>
      )}
      {productId && <input type="hidden" name="productId" value={productId} />}
      {productId && <input type="hidden" name="baseVersionId" value={baseVersionId ?? ""} />}

      <Section n={1} heading={heading} lead="From the front of the pack.">
        {barcodeLocked !== undefined ? (
          <div className={f.field}>
            <span>Barcode</span>
            <span className={`${e.locked} ${e.code}`}>{barcodeLocked ?? "none"}</span>
          </div>
        ) : (
          <Text name="barcode" label="Barcode" wrap={e.narrow} className={e.code} inputMode="numeric" defaultValue={v.barcode} maxLength={20} autoComplete="off" />
        )}
        <div className={e.cols3}>
          <Text name="name" label="Name" wrap={e.span2} required defaultValue={v.name} maxLength={200} />
          <Text name="brand" label="Brand" required defaultValue={v.brand} maxLength={120} />
        </div>
        <div className={e.cols3}>
          <label className={f.field}>
            Category
            <select className={f.input} name="categoryId" defaultValue={v.categoryId ?? ""} required>
              <option value="">Choose…</option>
              {categories
                .filter((c) => c.id !== "uncategorised")
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </select>
          </label>
          <label className={f.field}>
            Food or drink
            <select className={f.input} name="kind" defaultValue={v.kind ?? ""} required>
              <option value="">Choose…</option>
              <option value="food">Food (per 100 g)</option>
              <option value="drink">Drink (per 100 ml)</option>
            </select>
          </label>
          <Text name="packSize" label="Pack size (g or ml)" inputMode="decimal" defaultValue={v.packSize} />
        </div>
      </Section>

      <Section n={2} heading={heading}>
        <div className={f.field}>
          <label htmlFor="pe-f-ingredientsText">Ingredients, as printed</label>
          <textarea
            id="pe-f-ingredientsText"
            className={`${f.input} ${e.textarea}`}
            name="ingredientsText"
            rows={5}
            defaultValue={v.ingredientsText}
            maxLength={4000}
            aria-describedby="pe-f-ingredientsText-hint"
          />
          <span className={f.hint} id="pe-f-ingredientsText-hint">
            Keep brackets: &ldquo;Seasoning (salt, fish sauce)&rdquo;. Include any &ldquo;Allergy advice&rdquo; line.
          </span>
        </div>
        <Text name="mayContain" label="&ldquo;May contain&rdquo; statement" defaultValue={v.mayContain} maxLength={400} />
      </Section>

      <Section
        n={3}
        heading={heading}
        lead="As printed. Leave a row blank if it isn't on the label. Give kcal or kJ, and salt or sodium; we convert the other."
      >
        <div className={e.cols3}>
          <label className={f.field}>
            Values are per
            <select className={f.input} name="basis" defaultValue={v.basis ?? "100g"}>
              <option value="100g">100 g</option>
              <option value="100ml">100 ml</option>
              <option value="serving">serving</option>
            </select>
          </label>
          <Text name="servingSize" label="Serving size (g or ml)" inputMode="decimal" defaultValue={v.servingSize} />
        </div>
        <div className={e.tables}>
          <div className={e.table}>
            <p className={e.tableHead}>Nutrition table</p>
            {NUTRIENTS.map(([name, label, sub]) => (
              <label key={name} className={sub ? e.rowSub : e.row}>
                {label}
                <input className={e.cell} name={name} inputMode="decimal" defaultValue={v[name]} autoComplete="off" />
              </label>
            ))}
          </div>
          <div className={e.table}>
            <p className={e.tableHead}>Also on the label (blank if not printed)</p>
            {EXTRA_FIELDS.map(([name, , label]) => (
              <label key={name} className={e.row}>
                {label}
                <input className={e.cell} name={name} inputMode="decimal" defaultValue={v[name]} autoComplete="off" />
              </label>
            ))}
          </div>
        </div>
      </Section>

      <Section n={4} heading={heading} lead="The small print: registration, marks and where it was made.">
        <input type="hidden" name="factsShown" value="yes" />
        <Text
          name="description"
          label="What it is"
          defaultValue={v.description}
          maxLength={300}
          placeholder="Toasted corn flakes eaten with milk."
          hint="One plain sentence about the product. Shoppers see it on the product page under “What it is”. No health claims."
        />
        <div className={e.cols2}>
          <Text
            name="nafdac"
            label="NAFDAC number"
            className={e.code}
            defaultValue={v.nafdac}
            maxLength={20}
            placeholder="A1-1234"
            hint={<>Proof it is sold in Nigeria: results stop saying &ldquo;may not be the Nigerian recipe&rdquo;.</>}
          />
          <Text
            name="certifications"
            label="Marks on the pack"
            defaultValue={v.certifications}
            maxLength={200}
            placeholder="halal, son certified"
            hint="Comma-separated: halal, kosher, vegan, vegetarian, organic, gluten-free, fairtrade, son certified."
          />
          <Text name="manufacturer" label="Made by" defaultValue={v.manufacturer} maxLength={200} />
          <Text name="madeIn" label="Made in (country)" defaultValue={v.madeIn} maxLength={80} />
        </div>
        <label className={f.check}>
          <input type="checkbox" name="allergensReviewed" value="yes" defaultChecked={v.allergensReviewed === "yes"} />
          <span className={f.checkText}>I checked the allergy advice and &ldquo;may contain&rdquo; statement against the pack.</span>
        </label>
        <label className={f.check}>
          <input type="checkbox" name="originConfirmed" value="yes" defaultChecked={v.originConfirmed === "yes"} />
          <span className={f.checkText}>
            This is the product sold in Nigeria (Nigerian recipe), checked against a pack bought here. Results stop saying &ldquo;may not
            be the Nigerian recipe&rdquo;.
          </span>
        </label>
      </Section>

      <section className={e.finish} aria-labelledby="pe-save-h" id="pe-save">
        <FinishHeading className={e.finishTitle} id="pe-save-h">
          <span className={e.sectionNum} aria-hidden="true">
            5
          </span>
          Check and save
        </FinishHeading>
        {!verified && (
          <label className={f.check}>
            <input type="checkbox" name="verify" value="yes" defaultChecked={v.verify === "yes"} />
            <span className={f.checkText}>
              I checked every field against the physical pack (or clear photos of it). Mark as verified, shown as &ldquo;Checked
              against pack&rdquo;; {selfApprove ? "it needs a second reviewer unless you publish it now (below)." : "a second reviewer must approve."}
            </span>
          </label>
        )}
        {verified && <input type="hidden" name="verify" value="yes" />}

        {selfApprove && (
          <Text
            name="selfApproveReason"
            label="Publish now without a second reviewer: why? (optional)"
            defaultValue={v.selfApproveReason}
            maxLength={480}
            minLength={5}
            hint={
              <>
                Fill this in to publish your change now. It is recorded with your name and the time in the audit log, and the version is
                marked &ldquo;Self-approved&rdquo;. Leave it blank to wait for another reviewer.
              </>
            }
          />
        )}

        <div className={e.save}>
          <button className={s.btn} type="submit" disabled={pending}>
            {pending ? "Saving…" : productId ? "Save new version" : "Create product"}
          </button>
          <p className={e.saveNote}>
            Changes to ingredients, &ldquo;may contain&rdquo;, category, food/drink, or a value that changes a traffic-light band need a
            second reviewer before they go live{selfApprove ? ", unless you publish them now with a reason" : ""}.
          </p>
        </div>
      </section>
    </form>
  );
}
