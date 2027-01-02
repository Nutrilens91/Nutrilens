"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { PhotoTile } from "./photo-tile";
import f from "./forms.module.css";
import lc from "./label-check.module.css";
import c from "./submit.module.css";
import s from "./ui.module.css";

/**
 * Check a product from its label, step 1: photos. Each is shrunk on the phone and uploaded
 * straight to private storage as soon as it's chosen (PhotoTile); this form sends only the
 * upload tickets. The server reads the photos and lets them go: nothing is kept.
 *
 * Any one photo is enough, so the form says what the photos added so far will give. Once the
 * label is read, it says what was read (the nutrition table, the ingredients) and offers the
 * result in one tap: scanning and reading a label are one screen (personal nutrition AI plan,
 * 2026-12-23). `barcode`: the scan that found nothing, carried along so the product can be
 * added with it later.
 */

const SLOTS = [
  { slot: "ingredients", label: "Ingredients list", hint: "The whole list, with any “Allergy advice” or “May contain” line." },
  { slot: "nutrition", label: "Nutrition table", hint: "Every row and the column headings." },
  { slot: "front", label: "Front of the pack", hint: "Optional. The name and brand." },
] as const;
type Slot = (typeof SLOTS)[number]["slot"];

/** What the photos added so far are enough for. */
function outcome(ready: Partial<Record<Slot, boolean>>): string {
  if (ready.ingredients && ready.nutrition) return "Enough for the full check: your allergies, the ingredients and the nutrition rating.";
  if (ready.ingredients) return "Enough to check your allergies and the ingredients. Add the nutrition table for a rating.";
  if (ready.nutrition) return "Enough for a nutrition rating. Add the ingredients list to check your allergies.";
  if (ready.front) return "Enough for an estimated rating by name. Add the label for a check of this pack itself.";
  return "Add a photo to start. One is enough.";
}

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
  const [ready, setReady] = useState<Partial<Record<Slot, boolean>>>({});
  const count = SLOTS.filter((x) => ready[x.slot]).length;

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
        // The tiles are gone from here on (their photos were read and deleted).
        setReady({});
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

  if (reading) {
    const read = (ok: boolean) => <span className={`${s.pill} ${ok ? s.good : s.neutral}`}>{ok ? "Read" : "Not read"}</span>;
    return (
      <div className={lc.box} role="status">
        <h3 className={lc.resultTitle}>Here is what we read</h3>
        <dl className={s.rows}>
          <div className={s.row}>
            <dt>Ingredients</dt>
            <dd>{read(reading.ingredients)}</dd>
          </div>
          <div className={s.row}>
            <dt>Nutrition table</dt>
            <dd>{read(reading.nutrition)}</dd>
          </div>
          {barcode && (
            <div className={s.row}>
              <dt>Barcode</dt>
              <dd>Noted for our team</dd>
            </div>
          )}
        </dl>
        {!reading.nutrition && <p className={lc.topText}>Without the nutrition table only the allergy and ingredient checks can run. You can type the values on the next page.</p>}
        {!reading.ingredients && <p className={lc.topText}>Without the ingredients list your allergies can&apos;t be checked. You can type the list on the next page.</p>}
        <div className={lc.actions}>
          <button type="button" className={s.btn} onClick={() => router.push(reading.url)}>
            {reading.unsure > 0 ? `Check ${reading.unsure === 1 ? "1 value" : `${reading.unsure} values`}, then see my result` : "See what it means for me"}
          </button>
          <button type="button" className={s.btnSecondary} onClick={() => setReading(null)}>
            Use other photos
          </button>
        </div>
      </div>
    );
  }

  return (
    <form className={lc.box} method="post" action="/api/label-check" onSubmit={(e) => void onSubmit(e)}>
      {barcode && <input type="hidden" name="barcode" value={barcode} />}
      <div className={lc.top}>
        <p className={lc.topText}>Take a photo or choose one from your gallery. Each uploads as soon as you add it.</p>
        <span className={count > 0 ? c.countDone : c.count}>
          {count} of {SLOTS.length} added
        </span>
      </div>
      <div className={c.tiles}>
        {SLOTS.map(({ slot, label, hint }) => (
          <PhotoTile
            key={slot}
            name={`photo_${slot}`}
            label={label}
            hint={hint}
            onReady={(r) => setReady((prev) => (Boolean(prev[slot]) === r ? prev : { ...prev, [slot]: r }))}
          />
        ))}
      </div>
      <noscript>
        <p className={f.error}>Checking from photos needs JavaScript: photos are uploaded securely from your browser.</p>
      </noscript>
      {error && (
        <p role="alert" className={f.error}>
          {error}
        </p>
      )}
      {busy ? (
        <div className={lc.reading} role="status">
          <span className={lc.bar} aria-hidden="true" />
          <p className={lc.readingText}>Reading the label. This usually takes 10 to 20 seconds.</p>
        </div>
      ) : (
        <div className={c.send}>
          <button className={s.btn} type="submit">
            Read the label
          </button>
          <p className={c.sendNote} role="status">
            {outcome(ready)}
          </p>
        </div>
      )}
    </form>
  );
}
