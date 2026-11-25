"use client";

import { useActionState } from "react";
import f from "./forms.module.css";
import s from "./ui.module.css";

/**
 * The label's fields, as printed, with flagged ones highlighted (D2). Used by the submitter
 * ("check what we read") and by the reviewer (correct against the photos).
 * Keeps what was typed when the server returns errors.
 */

const NUMBER = "[0-9]+([.,][0-9]+)?";
const NUMBER_TITLE = "A number, e.g. 12 or 0.5";

export interface FieldsState {
  errors: string[];
  values: Record<string, string>;
  attempt: number;
}

const TEXT: [name: string, label: string, hint?: string][] = [
  ["name", "Product name"],
  ["brand", "Brand"],
  ["packSize", "Pack size (g or ml)"],
];
const NUTRIENTS: [string, string][] = [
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

export function LabelFieldsForm({
  action,
  initial,
  flags,
  categories,
  hidden,
  submitLabel,
  allowNotSure,
}: {
  action: (prev: FieldsState, form: FormData) => Promise<FieldsState>;
  initial: Record<string, string>;
  flags: { field: string; message: string }[];
  categories: { id: string; name: string }[];
  hidden: Record<string, string>;
  submitLabel: string;
  allowNotSure?: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, { errors: [], values: initial, attempt: 0 });
  const v = state.values;
  const flagFor = (name: string) => flags.filter((x) => x.field === name).map((x) => x.message);

  const field = (name: string, label: string, input: React.ReactNode) => {
    const msgs = flagFor(name);
    return (
      <label key={name} className={`${f.field} ${msgs.length ? s.flagged : ""}`}>
        {label}
        {input}
        {msgs.map((m) => (
          <span key={m} className={s.flagText}>
            Check this: {m}
          </span>
        ))}
      </label>
    );
  };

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
      {flags.length > 0 && (
        <p className={s.banner}>
          {flags.length} {flags.length === 1 ? "value needs" : "values need"} a second look. Compare {flags.length === 1 ? "it" : "them"} with the
          photos.
        </p>
      )}
      {Object.entries(hidden).map(([k, val]) => (
        <input key={k} type="hidden" name={k} value={val} />
      ))}
      {TEXT.map(([name, label]) =>
        field(
          name,
          label,
          name === "packSize" ? (
            <input className={f.input} name={name} defaultValue={v[name]} maxLength={12} inputMode="decimal" pattern={NUMBER} title={NUMBER_TITLE} />
          ) : (
            <input className={f.input} name={name} defaultValue={v[name]} maxLength={200} required minLength={2} />
          ),
        ),
      )}
      <div className={s.grid2}>
        {field(
          "categoryId",
          "Category",
          <select className={f.input} name="categoryId" defaultValue={v.categoryId ?? ""}>
            <option value="">{allowNotSure ? "Not sure" : "Choose…"}</option>
            {categories
              .filter((c) => c.id !== "uncategorised")
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </select>,
        )}
        {field(
          "kind",
          "Food or drink",
          <select className={f.input} name="kind" defaultValue={v.kind ?? "food"}>
            <option value="food">Food</option>
            <option value="drink">Drink</option>
          </select>,
        )}
      </div>
      {field("ingredientsText", "Ingredients, exactly as printed", <textarea className={f.input} name="ingredientsText" rows={5} defaultValue={v.ingredientsText} maxLength={4000} aria-describedby="ingredients-hint" />)}
      <span className={f.hint} id="ingredients-hint">
        Include the allergy advice line too (e.g. &ldquo;Allergy advice: contains wheat, milk&rdquo;): we use it to check allergies.
      </span>
      {field("mayContain", "“May contain” statement (if any)", <input className={f.input} name="mayContain" defaultValue={v.mayContain} maxLength={400} />)}
      <fieldset className={f.fieldset}>
        <legend className={f.legend}>Nutrition table</legend>
        <div className={s.grid2}>
          {field(
            "basis",
            "Values are per",
            <select className={f.input} name="basis" defaultValue={v.basis ?? "100g"}>
              <option value="100g">100 g</option>
              <option value="100ml">100 ml</option>
              <option value="serving">serving</option>
            </select>,
          )}
          {field("servingSize", "Serving size (g or ml)", <input className={f.input} name="servingSize" inputMode="decimal" pattern={NUMBER} title={NUMBER_TITLE} defaultValue={v.servingSize} maxLength={12} />)}
        </div>
        <div className={s.grid3}>
          {NUTRIENTS.map(([name, label]) => field(name, label, <input className={f.input} name={name} inputMode="decimal" pattern={NUMBER} title={NUMBER_TITLE} defaultValue={v[name]} maxLength={12} />))}
        </div>
        <span className={f.hint}>Leave blank what isn&apos;t on the label. Use a dot for decimals.</span>
      </fieldset>
      <button className={s.btn} type="submit" disabled={pending}>
        {pending ? "Saving…" : submitLabel}
      </button>
    </form>
  );
}
