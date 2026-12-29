"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { PhotoTile } from "./photo-tile";
import f from "./forms.module.css";
import c from "./submit.module.css";
import s from "./ui.module.css";

/**
 * Submit a product, step 1: three photos and the barcode. Each photo is shrunk on the phone and
 * uploaded straight to private storage as soon as it's chosen (PhotoTile); this form sends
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
  const id = useId();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [existing, setExisting] = useState<string | null>(null);
  const [ready, setReady] = useState<Record<string, boolean>>({});
  const count = SLOTS.filter(({ slot }) => ready[slot]).length;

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
    <form className={c.form} method="post" action="/api/submissions" onSubmit={(e) => void onSubmit(e)}>
      <section className={c.panel} aria-labelledby={`${id}-photos`}>
        <div className={c.panelHead}>
          <h2 id={`${id}-photos`} className={c.panelTitle}>
            Photos of the pack
          </h2>
          <span className={count === SLOTS.length ? c.countDone : c.count}>
            {count} of {SLOTS.length} ready
          </span>
        </div>
        <p className={c.panelLead}>Three photos, one for each part of the label. Each uploads as soon as you take it.</p>
        <div className={c.tiles}>
          {SLOTS.map(({ slot, label, hint }) => (
            <PhotoTile
              key={slot}
              name={`photo_${slot}`}
              label={label}
              hint={hint}
              required
              onReady={(r) => setReady((prev) => (Boolean(prev[slot]) === r ? prev : { ...prev, [slot]: r }))}
            />
          ))}
        </div>
        <noscript>
          <p className={f.error}>Adding a product needs JavaScript: photos are uploaded securely from your browser.</p>
        </noscript>
      </section>

      <section className={c.panel} aria-labelledby={`${id}-barcode`}>
        <div className={c.panelHead}>
          <h2 id={`${id}-barcode`} className={c.panelTitle}>
            Barcode
          </h2>
          <span className={c.optional}>Optional</span>
        </div>
        <div className={`${f.field} ${c.barcodeField}`}>
          <label htmlFor={`${id}-code`}>The numbers under the bars</label>
          <input
            id={`${id}-code`}
            className={`${f.input} ${c.barcodeInput}`}
            name="barcode"
            inputMode="numeric"
            pattern="[0-9 ]{8,20}"
            title="8 to 14 digits"
            defaultValue={barcode}
            maxLength={20}
            autoComplete="off"
            aria-describedby={`${id}-code-hint`}
          />
          <span className={f.hint} id={`${id}-code-hint`}>
            8 to 14 digits. It lets people find this product by scanning it.
          </span>
        </div>
      </section>

      {children}
      {error && (
        <p role="alert" className={f.error}>
          {error} {existing && <a href={`/report?product=${encodeURIComponent(existing)}`}>Report a problem with it instead</a>}
        </p>
      )}
      <div className={c.send}>
        <button className={s.btn} type="submit" disabled={busy}>
          {busy ? "Sending…" : "Next: enter the details"}
        </button>
        <span className={c.sendNote}>Nothing is sent for review until you&apos;ve checked the details.</span>
      </div>
    </form>
  );
}
