"use client";

import { useEffect, useRef } from "react";
import f from "./forms.module.css";

const KEY = "nl_signup_email";
const MAX_AGE_MS = 10 * 60 * 1000;

/**
 * The sign-up email field, kept when the form comes back with an error (UX audit 2026-11-28:
 * "?e=weak_password" cleared what the person typed).
 *
 * The address is never put in the URL, and public pages may not read cookies on the server
 * (loophole W2), so it stays in this tab: saved to sessionStorage when the form is sent, put
 * back only when the page reopens with an error, and deleted otherwise. Without JavaScript the
 * field starts empty, as before.
 */
export function RememberedEmail({ hasError }: { hasError: boolean }) {
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const input = ref.current;
    if (!input) return;
    try {
      const raw = sessionStorage.getItem(KEY);
      sessionStorage.removeItem(KEY);
      if (hasError && raw && !input.value) {
        const saved = JSON.parse(raw) as { email?: unknown; at?: unknown };
        if (typeof saved.email === "string" && typeof saved.at === "number" && Date.now() - saved.at < MAX_AGE_MS) {
          input.value = saved.email.slice(0, 254);
        }
      }
    } catch {
      // Storage blocked (private mode): the field just starts empty.
    }
    const form = input.form;
    if (!form) return;
    const remember = () => {
      try {
        sessionStorage.setItem(KEY, JSON.stringify({ email: input.value, at: Date.now() }));
      } catch {
        // Not saved: nothing else depends on it.
      }
    };
    form.addEventListener("submit", remember);
    return () => form.removeEventListener("submit", remember);
  }, [hasError]);

  return <input ref={ref} className={f.input} type="email" name="email" autoComplete="email" required maxLength={254} />;
}
