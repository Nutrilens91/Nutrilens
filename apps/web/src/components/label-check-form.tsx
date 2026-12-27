"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { PhotoInput } from "./photo-input";
import f from "./forms.module.css";
import s from "./ui.module.css";

/**
 * Check a product from its label, step 1: photos. Each is uploaded straight to private storage
 * as soon as it's chosen (PhotoInput); this form sends only the upload tickets. The server
 * reads the photos and lets them go: nothing is kept.
 *
 * Once the label is read, the form says what was read (the nutrition table, the ingredients)
 * and offers the result in one tap: scanning and reading a label are one screen (personal
 * nutrition AI plan, 2026-12-23). `barcode`: the scan that found nothing, carried along so the
 * product can be added with it later.
 */

const SLOTS = [
  { slot: "ingredients", label: "Ingredients list (recommended)", hint: "The whole list, in focus, no glare. Include any “Allergy advice” or “May contain” line. It is what your allergies are checked against.", required: false },
  { slot: "nutrition", label: "Nutrition table (recommended)", hint: "Every row and the column headings.", required: false },
  { slot: "front", label: "Front of the pack (optional)", hint: "On its own it is enough for an estimated rating by name.", required: false },
] as const;

interface Reading {
  url: string;
  ingredients: boolean;
  nutrition: boolean;
  /** Values the AI wasn't sure of: the person checks these before the result. */
  unsure: number;
}

export function LabelCheckForm({ barcode }: { barcode?: string }) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState<Reading | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    const body = new URLSearchParams();
    for (const [k, v] of new FormData(e.currentTarget).entries()) if (typeof v === "string") body.append(k, v);
    if (![...body.keys()].some((k) => k.startsWith("photo_"))) {
      setError("Add at least one photo of the pack and wait for it to say “Uploaded”.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/label-check", { method: "POST", body, headers: { Accept: "application/json" } });
      const data = (await res.json().catch(() => ({}))) as Partial<Reading> & { error?: string };
      if (data.url) {
        // Nothing could be read, or only the name: straight to the page that takes it from there.
        if (!data.ingredients && !data.nutrition) return router.push(data.url);
        setReading({ url: data.url, ingredients: !!data.ingredients, nutrition: !!data.nutrition, unsure: data.unsure ?? 0 });
        setBusy(false);
        return;
      }
      setError(data.error ?? "Something went wrong. Try again.");
    } catch {
      setError("No connection. Check your data or Wi-Fi and try again.");
    }
    setBusy(false);
  }

  if (reading)
    return (
      <div className={f.form} role="status">
        <dl className={s.rows}>
          <div className={s.row}>
            <dt>Nutrition table</dt>
            <dd>{reading.nutrition ? "Read" : "Not read"}</dd>
          </div>
          <div className={s.row}>
            <dt>Ingredients</dt>
            <dd>{reading.ingredients ? "Read" : "Not read"}</dd>
          </div>
          <div className={s.row}>
            <dt>Barcode</dt>
            <dd>{barcode ? "Noted for our team" : "Not needed"}</dd>
          </div>
        </dl>
        {!reading.nutrition && <p className={s.note}>Without the nutrition table only the allergy and ingredient checks can run. You can type the values on the next page.</p>}
        <button type="button" className={s.btn} onClick={() => router.push(reading.url)}>
          {reading.unsure > 0 ? `Check ${reading.unsure === 1 ? "1 value" : `${reading.unsure} values`}, then see my result` : "See what it means for me"}
        </button>
        <button type="button" className={s.btnSecondary} onClick={() => setReading(null)}>
          Use other photos
        </button>
      </div>
    );

  return (
    <form className={f.form} method="post" action="/api/label-check" onSubmit={(e) => void onSubmit(e)}>
      {barcode && <input type="hidden" name="barcode" value={barcode} />}
      {SLOTS.map(({ slot, label, hint, required }) => (
        <PhotoInput key={slot} name={`photo_${slot}`} label={label} hint={hint} required={required} />
      ))}
      <noscript>
        <p className={f.error}>Checking from photos needs JavaScript: photos are uploaded securely from your browser.</p>
      </noscript>
      {error && (
        <p role="alert" className={f.error}>
          {error}
        </p>
      )}
      <button className={s.btn} type="submit" disabled={busy}>
        {busy ? "Reading the label…" : "Read the label"}
      </button>
    </form>
  );
}
