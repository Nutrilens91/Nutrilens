"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore, type FormEvent } from "react";
import type { Nutrients } from "@nutrilens/rules";
import { amountLabel, clampPacks, estimateFor, formatNutrient, hasPackSize, MAX_PACKS, PACK_STEP, packUnit } from "@/lib/intake-view";
import { newClientId, sendLog } from "@/lib/log-queue";
import { OfflineStatus } from "./offline-status";
import f from "./forms.module.css";
import l from "./log.module.css";
import s from "./ui.module.css";

const noop = () => () => {};

export interface LogProductFacts {
  kind: "food" | "drink";
  packSize: number;
  nutr: Nutrients;
  /** So the estimate clears the same implausible zeros as the verdict (Retest 4). */
  name?: string;
  categoryId?: string;
  categoryName?: string;
  /** The portion its score uses (spreads 10 g, cubes 4 g): the stepper counts these (Retest 3 S5). */
  portion?: { size: number; label: string } | null;
}

/**
 * "Add to my food log" on a stored result (F13). The scan id travels with the entry (B2).
 *
 * Without JavaScript it is a plain form post to /api/log (the native number stepper works on
 * its own). With JavaScript the entry goes through sendLog(), which may queue it offline.
 * The estimate shown here is a preview only: the server recomputes and stores its own.
 */
export function LogForm({
  scanId,
  personId,
  clientId: initialClientId,
  product,
  maxTime,
  minTime,
  notEatenHref,
}: {
  scanId: string;
  /** One of the people the account shops for; left out for the account holder. */
  personId?: string;
  /** Rendered by the server so a no-JavaScript double submit is still stored once. */
  clientId: string;
  product: LogProductFacts;
  /** datetime-local bounds (Nigerian time). */
  maxTime: string;
  minTime: string;
  /** "Not eaten": nothing is stored. */
  notEatenHref: string;
}) {
  const router = useRouter();
  const [packs, setPacks] = useState(1);
  const [packsText, setPacksText] = useState("1");
  const [clientId, setClientId] = useState(initialClientId);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  // True after hydration: the − / + buttons only work with JavaScript.
  const hydrated = useSyncExternalStore(noop, () => true, () => false);

  const known = hasPackSize(product.packSize);
  // A small portion only stands in when the pack size isn't known.
  const portion = !known && product.portion ? product.portion : null;
  const unit = portion ? portion.size : packUnit(product.packSize);
  const grams = packs * unit;
  const est = estimateFor({ packSize: product.packSize, nutr: product.nutr, kind: product.kind, name: product.name ?? "", categoryId: product.categoryId ?? "", categoryName: product.categoryName ?? "" }, grams);

  function step(delta: number) {
    const next = clampPacks(packs + delta);
    setPacks(next);
    setPacksText(String(next));
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending) return;
    const form = new FormData(e.currentTarget);
    const when = String(form.get("eatenAt") ?? "");
    const eatenAt = when ? new Date(`${when.length === 16 ? `${when}:00` : when}+01:00`).toISOString() : undefined;
    setPending(true);
    setStatus(null);
    const r = await sendLog({ clientId, scanId, quantity: Math.round(grams * 1000) / 1000, ...(eatenAt ? { eatenAt } : {}), ...(personId ? { personId } : {}) });
    setPending(false);
    if (r.status === "error") {
      setStatus({
        tone: "error",
        text:
          r.error === "invalid"
            ? "Please check the amount and time. The time can't be in the future or more than a year ago."
            : r.error === "rate_limited"
              ? "Too many changes. Please wait a few minutes and try again."
              : "Couldn't log that. Please try again.",
      });
      return;
    }
    // A fresh id for the next entry; this one is stored (or queued) once.
    setClientId(newClientId());
    setStatus({
      tone: "ok",
      text: r.status === "queued" ? "Saved on this phone. It will be added when you're back online." : "Logged. See your totals in your food log.",
    });
    if (r.status === "sent") router.refresh();
  }

  return (
    <form method="post" action="/api/log" className={f.form} onSubmit={(e) => void submit(e)}>
      <input type="hidden" name="scanId" value={scanId} />
      <input type="hidden" name="clientId" value={clientId} />
      {personId && <input type="hidden" name="personId" value={personId} />}
      <div className={f.field}>
        {portion && <input type="hidden" name="portion" value={portion.size} />}
        <label htmlFor="log-packs">
          {known
            ? "How much? (packs)"
            : portion
              ? `How much? (portions of ${portion.size} ${product.kind === "drink" ? "ml" : "g"})`
              : "How much? (in 100 " + (product.kind === "drink" ? "ml" : "g") + " portions)"}
        </label>
        <div className={l.stepper}>
          {hydrated && (
            <button type="button" className={l.stepButton} aria-label="Less" disabled={packs <= PACK_STEP} onClick={() => step(-PACK_STEP)}>
              −
            </button>
          )}
          <input
            id="log-packs"
            name="packs"
            type="number"
            inputMode="decimal"
            className={f.input}
            min={PACK_STEP}
            max={MAX_PACKS}
            step={PACK_STEP}
            required
            value={packsText}
            onChange={(e) => {
              setPacksText(e.target.value);
              const n = Number(e.target.value);
              if (Number.isFinite(n) && n > 0) setPacks(clampPacks(n));
            }}
            onBlur={() => setPacksText(String(packs))}
          />
          {hydrated && (
            <button type="button" className={l.stepButton} aria-label="More" disabled={packs >= MAX_PACKS} onClick={() => step(PACK_STEP)}>
              +
            </button>
          )}
        </div>
        <span className={l.amount} aria-live="polite">
          {amountLabel(grams, product.packSize, product.kind)}
        </span>
      </div>

      <dl className={l.estimates} aria-label="Estimated amounts">
        <div className={l.estimate}>
          <dt>Sugar</dt>
          <dd>{formatNutrient(est.sugars_g, "g", false)}</dd>
        </div>
        <div className={l.estimate}>
          <dt>Salt</dt>
          <dd>{formatNutrient(est.salt_g, "g", false)}</dd>
        </div>
        <div className={l.estimate}>
          <dt>Fat</dt>
          <dd>{formatNutrient(est.fat_g, "g", false)}</dd>
        </div>
        <div className={l.estimate}>
          <dt>Calories</dt>
          <dd>{formatNutrient(est.energy_kcal, "kcal", false)}</dd>
        </div>
      </dl>
      {est.hasGaps && <p className={s.note}>Some values aren&apos;t on the label, so your totals will show &quot;at least&quot;.</p>}

      <label className={f.field} htmlFor="log-time">
        {product.kind === "drink" ? "When did you have it?" : "When did you eat it?"} <span className={f.hint}>Leave empty for now. Nigerian time.</span>
        <input id="log-time" name="eatenAt" type="datetime-local" className={f.input} min={minTime} max={maxTime} />
      </label>

      {status && (
        <p role={status.tone === "ok" ? "status" : "alert"} className={status.tone === "ok" ? f.success : f.error}>
          {status.text}
        </p>
      )}
      <div className={l.choices}>
        <button type="submit" className={s.btn} disabled={pending}>
          {pending ? "Logging…" : "Add to my food log"}
        </button>
        <Link className={s.btnSecondary} href={notEatenHref} scroll={false}>
          {product.kind === "drink" ? "I didn't have it" : "I didn't eat it"}
        </Link>
      </div>
      <OfflineStatus />
    </form>
  );
}
