"use client";

import { useActionState } from "react";
import f from "./forms.module.css";
import s from "./ui.module.css";

type State = { error: string; message?: string };

/** A form bound to a Server Action that shows its error or message inline. */
export function ActionForm({
  action,
  submitLabel,
  children,
  secondary,
}: {
  action: (prev: State, form: FormData) => Promise<State>;
  submitLabel: string;
  children?: React.ReactNode;
  secondary?: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, { error: "" });
  return (
    <form action={formAction} className={f.form}>
      {children}
      {state.message && (
        <p role="status" className={f.success}>
          {state.message}
        </p>
      )}
      {state.error && (
        <p role="alert" className={`${f.error} ${s.preLine}`}>
          {state.error}
        </p>
      )}
      <button type="submit" className={secondary ? s.btnSecondary : s.btn} disabled={pending}>
        {pending ? "Working…" : submitLabel}
      </button>
    </form>
  );
}
