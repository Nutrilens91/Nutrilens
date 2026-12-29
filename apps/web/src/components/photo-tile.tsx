"use client";

import { useId } from "react";
import { usePhotoUpload } from "./photo-input";
import c from "./submit.module.css";

/**
 * The same field as a tile: a picture of the chosen photo, what to photograph, and how the
 * upload is going. The (invisible) file input covers the whole tile, so a tap anywhere opens
 * the camera or file picker and a photo can be dropped onto it.
 */
export function PhotoTile({
  name,
  label,
  hint,
  required,
  onReady,
}: {
  name: string;
  label: string;
  hint: string;
  required?: boolean;
  onReady?: (ready: boolean) => void;
}) {
  const id = useId();
  const { fileRef, state, preview, clearPreview, onChange } = usePhotoUpload(onReady);
  const status =
    state.kind === "uploading" ? "Uploading securely…" : state.kind === "ready" ? "Uploaded ✓" : state.kind === "error" ? state.message : "";

  return (
    <div className={c.tile} data-state={state.kind}>
      <div className={c.shot}>
        {preview ? (
          // A local preview of the person's own file (blob: URL); nothing to optimise.
          // eslint-disable-next-line @next/next/no-img-element
          <img className={c.shotImg} src={preview} alt="" onError={clearPreview} />
        ) : (
          <svg className={c.shotIcon} viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2.2l1.2-1.8h6.2L16.3 7h2.2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z" />
            <circle cx="12" cy="13" r="3.4" />
          </svg>
        )}
      </div>
      <div className={c.tileBody}>
        <label htmlFor={id} className={c.tileLabel}>
          {label}
        </label>
        <span className={c.tileHint} id={`${id}-hint`}>
          {hint}
        </span>
        <span id={`${id}-status`} className={c.tileStatus} role="status" aria-live="polite">
          {status}
        </span>
        <span className={c.tileAction} aria-hidden="true">
          {state.kind === "empty" ? "Add photo" : state.kind === "error" ? "Try again" : "Change photo"}
        </span>
      </div>
      <input
        ref={fileRef}
        id={id}
        className={c.tileInput}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        capture="environment"
        required={required}
        onChange={(e) => void onChange(e)}
        aria-describedby={`${id}-hint ${id}-status`}
      />
      {state.kind === "ready" && <input type="hidden" name={name} value={state.ticket} />}
    </div>
  );
}
