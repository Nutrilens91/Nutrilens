"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { PhotoInput } from "./photo-input";
import f from "./forms.module.css";
import s from "./ui.module.css";

/**
 * Submit a product, step 1: barcode and three photos. Each photo is shrunk on the phone and
 * uploaded straight to private storage as soon as it's chosen (PhotoInput); this form sends
 * only the barcode, the upload tickets and the bot check. Step 2 (the submission page) is where
 * every detail on the label is typed or checked, and validated.
 */

const SLOTS = [
  { slot: "front", label: "Front of the pack", hint: "Name and brand readable." },
  { slot: "ingredients", label: "Ingredients list", hint: "The whole list, in focus, no glare." },
  { slot: "nutrition", label: "Nutrition table", hint: "Every row and the column headings." },
] as const;

declare global {
  interface Window {
    turnstile?: { reset: (el?: string | HTMLElement) => void };
  }
}

export function SubmitForm({ barcode, children }: { barcode: string; children?: React.ReactNode }) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [existing, setExisting] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    setExisting(null);
    const form = e.currentTarget;
    const body = new URLSearchParams();
    for (const [k, v] of new FormData(form).entries()) if (typeof v === "string") body.append(k, v);
    if (!SLOTS.every(({ slot }) => body.get(`photo_${slot}`))) {
      setError("Add all three photos and wait for each to say “Uploaded”.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/submissions", { method: "POST", body, headers: { Accept: "application/json" } });
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string; productId?: string };
      if (data.url) return router.push(data.url);
      setError(data.error ?? "Something went wrong. Try again.");
      if (data.productId) setExisting(data.productId);
    } catch {
      setError("No connection. Check your data or Wi-Fi and try again.");
    }
    // Turnstile tokens are single-use.
    window.turnstile?.reset();
    setBusy(false);
  }

  return (
    <form className={f.form} method="post" action="/api/submissions" onSubmit={(e) => void onSubmit(e)}>
      <label className={f.field}>
        Barcode (the numbers under the bars)
        <input className={f.input} name="barcode" inputMode="numeric" pattern="[0-9 ]{8,20}" title="8 to 14 digits" defaultValue={barcode} maxLength={20} autoComplete="off" />
      </label>
      {SLOTS.map(({ slot, label, hint }) => (
        <PhotoInput key={slot} name={`photo_${slot}`} label={label} hint={hint} required />
      ))}
      {children}
      <noscript>
        <p className={f.error}>Adding a product needs JavaScript: photos are uploaded securely from your browser.</p>
      </noscript>
      {error && (
        <p role="alert" className={f.error}>
          {error} {existing && <a href={`/report?product=${encodeURIComponent(existing)}`}>Report a problem with it instead</a>}
        </p>
      )}
      <button className={s.btn} type="submit" disabled={busy}>
        {busy ? "Sending…" : "Next: enter the details"}
      </button>
      <p className={s.note}>
        Photos go straight to private storage, are checked and cleaned (location and other hidden data removed) before anyone sees
        them, and are only seen by NutriLens reviewers and an automated text reader. They&apos;re never shown publicly. Please
        photograph only the packaging.
      </p>
    </form>
  );
}
