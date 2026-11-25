"use client";

import { useEffect, useId, useRef, useState } from "react";
import { UploadError, uploadPhoto } from "@/lib/direct-upload";
import f from "./forms.module.css";

type State = { kind: "empty" } | { kind: "uploading" } | { kind: "ready"; ticket: string } | { kind: "error"; message: string };

/**
 * A photo field that uploads straight to private storage as soon as a photo is chosen
 * (lib/direct-upload.ts). The file input has no name, so the photo itself is never part of the
 * form; only the upload ticket is, in a hidden field called `name`. While a photo is uploading
 * or has failed, the form can't be sent (the file input reports itself invalid).
 */
export function PhotoInput({ name, label, hint, required }: { name: string; label: string; hint?: string; required?: boolean }) {
  const id = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const [state, setState] = useState<State>({ kind: "empty" });

  useEffect(() => {
    const el = fileRef.current;
    if (!el) return;
    el.setCustomValidity(
      state.kind === "uploading" ? "Wait for the photo to finish uploading." : state.kind === "error" ? state.message : "",
    );
  }, [state]);
  useEffect(() => () => abort.current?.abort(), []);

  async function onChange(e: React.ChangeEvent<HTMLInputElement>) {
    abort.current?.abort();
    const file = e.target.files?.[0];
    if (!file) return setState({ kind: "empty" });
    const ctl = new AbortController();
    abort.current = ctl;
    setState({ kind: "uploading" });
    try {
      const ticket = await uploadPhoto(file, ctl.signal);
      if (!ctl.signal.aborted) setState({ kind: "ready", ticket });
    } catch (err) {
      if (ctl.signal.aborted) return;
      setState({ kind: "error", message: err instanceof UploadError ? err.message : "The upload didn't finish. Try again." });
    }
  }

  return (
    <div className={f.field}>
      <label htmlFor={id}>{label}</label>
      <input
        ref={fileRef}
        id={id}
        className={f.input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        capture="environment"
        required={required}
        onChange={(e) => void onChange(e)}
        aria-describedby={`${id}-status${hint ? ` ${id}-hint` : ""}`}
      />
      {hint && (
        <span className={f.hint} id={`${id}-hint`}>
          {hint}
        </span>
      )}
      <span id={`${id}-status`} className={state.kind === "error" ? f.error : f.hint} role="status" aria-live="polite">
        {state.kind === "uploading" ? "Uploading securely…" : state.kind === "ready" ? "Uploaded ✓" : state.kind === "error" ? state.message : ""}
      </span>
      {state.kind === "ready" && <input type="hidden" name={name} value={state.ticket} />}
    </div>
  );
}
