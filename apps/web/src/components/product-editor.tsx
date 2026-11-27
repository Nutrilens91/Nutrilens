"use client";

import { useActionState } from "react";
import type { EditorState } from "@/app/(private)/admin/actions";
import { EXTRA_FIELDS } from "@/lib/product-form";
import f from "./forms.module.css";
import s from "./ui.module.css";

/**
 * Catalogue editor form (A3). Enter values exactly as printed on the label; the server
 * converts kJ, sodium and per-serving values (H13/H14) and flags implausible panels (D2).
 * Keeps what you typed when there are errors.
 */

const NUTRIENTS: [name: string, label: string][] = [
  ["energyKcal", "Energy (kcal)"],
  ["energyKj", "Energy (kJ)"],
  ["fat", "Fat (g)"],
  ["saturates", "Saturated fat (g)"],
  ["sugars", "Sugars (g)"],
  ["salt", "Salt (g)"],
  ["sodium", "Sodium (g)"],
  ["carbs", "Carbohydrate (g)"],
  ["protein", "Protein (g)"],
  ["fibre", "Fibre (g)"],
];

export function ProductEditor({
  action,
  categories,
  initial,
  productId,
  baseVersionId,
  barcodeLocked,
  verified,
  selfApprove = false,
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
}) {
  const [state, formAction, pending] = useActionState(action, { errors: [], values: initial, attempt: 0 });
  const v = state.values;
  return (
    <form action={formAction} className={f.form} key={state.attempt}>
      {state.errors.length > 0 && (
        <div role="alert" className={f.error}>
          <ul>
            {state.errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </div>
      )}
      {productId && <input type="hidden" name="productId" value={productId} />}
      {productId && <input type="hidden" name="baseVersionId" value={baseVersionId ?? ""} />}

      <label className={f.field}>
        Barcode
        {barcodeLocked !== undefined ? (
          <span className={s.mono}>{barcodeLocked ?? "none"}</span>
        ) : (
          <input className={f.input} name="barcode" inputMode="numeric" defaultValue={v.barcode} maxLength={20} />
        )}
      </label>
      <label className={f.field}>
        Name
        <input className={f.input} name="name" required defaultValue={v.name} maxLength={200} />
      </label>
      <label className={f.field}>
        Brand
        <input className={f.input} name="brand" required defaultValue={v.brand} maxLength={120} />
      </label>
      <div className={s.grid2}>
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
      </div>
      <label className={f.field}>
        Pack size (g or ml)
        <input className={f.input} name="packSize" inputMode="decimal" defaultValue={v.packSize} />
      </label>
      <label className={f.field}>
        Ingredients, as printed
        <textarea className={f.input} name="ingredientsText" rows={4} defaultValue={v.ingredientsText} maxLength={4000} />
        <span className={f.hint}>Keep brackets: &ldquo;Seasoning (salt, fish sauce)&rdquo;. Include any &ldquo;Allergy advice&rdquo; line.</span>
      </label>
      <label className={f.field}>
        &ldquo;May contain&rdquo; statement
        <input className={f.input} name="mayContain" defaultValue={v.mayContain} maxLength={400} />
      </label>

      <fieldset className={f.fieldset}>
        <legend className={f.legend}>Nutrition, as printed</legend>
        <div className={s.grid2}>
          <label className={f.field}>
            Values are per
            <select className={f.input} name="basis" defaultValue={v.basis ?? "100g"}>
              <option value="100g">100 g</option>
              <option value="100ml">100 ml</option>
              <option value="serving">serving</option>
            </select>
          </label>
          <label className={f.field}>
            Serving size (g or ml)
            <input className={f.input} name="servingSize" inputMode="decimal" defaultValue={v.servingSize} />
          </label>
        </div>
        <div className={s.grid3}>
          {NUTRIENTS.map(([name, label]) => (
            <label key={name} className={f.field}>
              {label}
              <input className={f.input} name={name} inputMode="decimal" defaultValue={v[name]} />
            </label>
          ))}
        </div>
        <span className={f.hint}>Leave blank if not on the label. Give kcal or kJ, and salt or sodium; we convert the other.</span>
        <p className={f.legend}>Also on the label (blank if not printed)</p>
        <div className={s.grid3}>
          {EXTRA_FIELDS.map(([name, , label]) => (
            <label key={name} className={f.field}>
              {label}
              <input className={f.input} name={name} inputMode="decimal" defaultValue={v[name]} />
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className={f.fieldset}>
        <legend className={f.legend}>About the product</legend>
        <input type="hidden" name="factsShown" value="yes" />
        <div className={s.grid2}>
          <label className={f.field}>
            NAFDAC number
            <input className={f.input} name="nafdac" defaultValue={v.nafdac} maxLength={20} placeholder="A1-1234" />
            <span className={f.hint}>Proof it is sold in Nigeria: results stop saying &ldquo;may not be the Nigerian recipe&rdquo;.</span>
          </label>
          <label className={f.field}>
            Marks on the pack
            <input className={f.input} name="certifications" defaultValue={v.certifications} maxLength={200} placeholder="halal, son certified" />
            <span className={f.hint}>Comma-separated: halal, kosher, vegan, vegetarian, organic, gluten-free, fairtrade, son certified.</span>
          </label>
          <label className={f.field}>
            Made by
            <input className={f.input} name="manufacturer" defaultValue={v.manufacturer} maxLength={200} />
          </label>
          <label className={f.field}>
            Made in (country)
            <input className={f.input} name="madeIn" defaultValue={v.madeIn} maxLength={80} />
          </label>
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
      </fieldset>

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
        <label className={f.field}>
          Publish now without a second reviewer: why? (optional)
          <input className={f.input} name="selfApproveReason" defaultValue={v.selfApproveReason} maxLength={480} minLength={5} />
          <span className={f.hint}>
            Fill this in to publish your change now. It is recorded with your name and the time in the audit log, and the version is
            marked &ldquo;Self-approved&rdquo;. Leave it blank to wait for another reviewer.
          </span>
        </label>
      )}

      <button className={s.btn} type="submit" disabled={pending}>
        {pending ? "Saving…" : productId ? "Save new version" : "Create product"}
      </button>
      <p className={s.note}>
        Changes to ingredients, &ldquo;may contain&rdquo;, category, food/drink, or a value that changes a traffic-light band need a
        second reviewer before they go live{selfApprove ? ", unless you publish them now with a reason" : ""}.
      </p>
    </form>
  );
}
