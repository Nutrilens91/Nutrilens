"use client";

import { useId, useState, useSyncExternalStore } from "react";

const noop = () => () => {};
import f from "./forms.module.css";

/**
 * Password input with a show/hide button. The button keeps one name ("Show password") and
 * reports its state with aria-pressed (toggle-button pattern). It only appears once
 * JavaScript has loaded, so there is never a button that does nothing.
 * The field goes back to hidden when the form is sent, so the browser never saves a screenshot
 * or autofill prompt with the password showing.
 */
export function PasswordField({
  label,
  hint,
  name = "password",
  autoComplete,
  minLength,
}: {
  label: string;
  hint?: string;
  name?: string;
  autoComplete: "current-password" | "new-password";
  minLength?: number;
}) {
  const id = useId();
  // False while server-rendering and before hydration, true once JavaScript runs.
  const ready = useSyncExternalStore(noop, () => true, () => false);
  const [shown, setShown] = useState(false);

  return (
    <div className={f.field}>
      <label htmlFor={id}>{label}</label>
      {hint && (
        <span className={f.hint} id={`${id}-hint`}>
          {hint}
        </span>
      )}
      <div className={f.passwordWrap}>
        <input
          id={id}
          className={`${f.input} ${f.passwordInput}`}
          type={shown ? "text" : "password"}
          name={name}
          autoComplete={autoComplete}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          minLength={minLength}
          maxLength={128}
          aria-describedby={hint ? `${id}-hint` : undefined}
          onInvalid={() => setShown(false)}
          ref={(el) => {
            const form = el?.form;
            if (!form) return;
            const hide = () => setShown(false);
            form.addEventListener("submit", hide);
            return () => form.removeEventListener("submit", hide);
          }}
        />
        {ready && (
          <button
            type="button"
            className={f.passwordToggle}
            aria-label="Show password"
            aria-pressed={shown}
            aria-controls={id}
            onClick={() => setShown((v) => !v)}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {shown ? (
                <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19M14.12 14.12a3 3 0 1 1-4.24-4.24M1 1l22 22" />
              ) : (
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />
              )}
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}
