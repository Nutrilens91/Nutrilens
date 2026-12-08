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
 */

const SLOTS = [
  { slot: "ingredients", label: "Ingredients list", hint: "The whole list, in focus, no glare. Include any “Allergy advice” or “May contain” line.", required: true },
  { slot: "nutrition", label: "Nutrition table (recommended)", hint: "Every row and the column headings.", required: false },
  { slot: "front", label: "Front of the pack (optional)", hint: "Helps find the product if NutriLens already has it.", required: false },
] as const;

export function LabelCheckForm() {
  const router = useRouter();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    const body = new URLSearchParams();
    for (const [k, v] of new FormData(e.currentTarget).entries()) if (typeof v === "string") body.append(k, v);
    if (!body.get("photo_ingredients")) {
      setError("Add a photo of the ingredients list and wait for it to say “Uploaded”.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/label-check", { method: "POST", body, headers: { Accept: "application/json" } });
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (data.url) return router.push(data.url);
      setError(data.error ?? "Something went wrong. Try again.");
    } catch {
      setError("No connection. Check your data or Wi-Fi and try again.");
    }
    setBusy(false);
  }

  return (
    <form className={f.form} method="post" action="/api/label-check" onSubmit={(e) => void onSubmit(e)}>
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
