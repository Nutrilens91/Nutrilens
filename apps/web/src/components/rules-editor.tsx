"use client";

import { useActionState } from "react";
import { CONDITIONS as RULE_CONDITIONS } from "@nutrilens/rules";
import { CONDITION_LABEL } from "@/lib/messages";
import type { FieldsState } from "./label-fields-form";
import f from "./forms.module.css";
import s from "./ui.module.css";

/** Rules editor (A4): word lists one per line; thresholds and weights as numbers. */

const NUTRIENTS = [
  ["sugars_g", "Sugar"],
  ["fat_g", "Fat"],
  ["saturates_g", "Saturated fat"],
  ["salt_g", "Salt"],
  ["energy_kcal", "Calories"],
] as const;
const CONDITIONS: readonly (readonly [string, string])[] = [
  ...RULE_CONDITIONS.map((c) => [c, CONDITION_LABEL[c]?.label ?? c] as const),
  ["general", "General (no condition)"],
];

export function RulesEditor({
  action,
  initial,
  lexicons,
  readOnly,
}: {
  action: (prev: FieldsState, form: FormData) => Promise<FieldsState>;
  initial: Record<string, string>;
  lexicons: { id: string; label: string }[];
  readOnly?: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, { errors: [], values: initial, attempt: 0 });
  const v = state.values;
  const n = (name: string, label: string) => (
    <label key={name} className={f.field}>
      {label}
      <input className={f.input} name={name} defaultValue={v[name]} inputMode="decimal" readOnly={readOnly} />
    </label>
  );
  return (
    <form action={formAction} className={f.form} key={state.attempt}>
      {state.errors.length > 0 && (
        <div role="alert" className={f.error}>
          <ul>
            {state.errors.slice(0, 30).map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </div>
      )}
      <label className={f.field}>
        What changed and why (for the second admin and the record)
        <textarea className={f.input} name="notes" rows={3} defaultValue={v.notes} maxLength={2000} readOnly={readOnly} />
      </label>

      <fieldset className={f.fieldset}>
        <legend className={f.legend}>Allergen and intolerance words</legend>
        <p className={f.hint}>One word or phrase per line. &ldquo;Possible&rdquo; words give Caution. Exclusions are removed before matching.</p>
        {lexicons.map((l) => (
          <details key={l.id} className={s.card}>
            <summary className={s.cardTitle}>{l.label}</summary>
            <div className={s.grid3}>
              {(["terms", "possible", "exclusions"] as const).map((k) => (
                <label key={k} className={f.field}>
                  {k === "terms" ? "Contains" : k === "possible" ? "Possible source" : "Exclusions"}
                  <textarea className={f.input} name={`lex.${l.id}.${k}`} rows={8} defaultValue={v[`lex.${l.id}.${k}`]} readOnly={readOnly} />
                </label>
              ))}
            </div>
          </details>
        ))}
      </fieldset>

      <details className={s.card}>
        <summary className={s.cardTitle}>Scoring: cap, margins, thresholds and weights</summary>
        <div className={s.grid3}>
          {n("redCap", "Red cap (max score %)")}
          {n("missingWeightLimit", "Missing weight limit")}
          {n("alternativeMargin", "Alternatives: points better")}
          {n("alternativeMinCompleteness", "Alternatives: min completeness")}
        </div>
        {(["food", "drink"] as const).map((kind) => (
          <fieldset key={kind} className={f.fieldset}>
            <legend className={f.legend}>Thresholds per 100 {kind === "food" ? "g" : "ml"} (low / high)</legend>
            <div className={s.grid3}>
              {NUTRIENTS.flatMap(([k, label]) => [n(`th.${kind}.${k}.lo`, `${label} low`), n(`th.${kind}.${k}.hi`, `${label} high`)])}
            </div>
          </fieldset>
        ))}
        {CONDITIONS.map(([c, label]) => (
          <fieldset key={c} className={f.fieldset}>
            <legend className={f.legend}>Weights: {label}</legend>
            <div className={s.grid3}>{NUTRIENTS.map(([k, nl]) => n(`w.${c}.${k}`, nl))}</div>
          </fieldset>
        ))}
      </details>

      {!readOnly && (
        <button className={s.btn} type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save draft and preview impact"}
        </button>
      )}
    </form>
  );
}
