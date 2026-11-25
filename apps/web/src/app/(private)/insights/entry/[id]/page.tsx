import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import f from "@/components/forms.module.css";
import l from "@/components/log.module.css";
import s from "@/components/ui.module.css";
import { amountLabel, formatNutrient, hasPackSize, MAX_PACKS, PACK_STEP, packUnit } from "@/lib/intake-view";
import { logError } from "@/lib/log-messages";
import { getMyLog, toLocalInput } from "@/server/dal";
import { requireOnboarded } from "@/server/session";

export const metadata: Metadata = { title: "Edit entry", robots: { index: false } };

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/** Edit the amount or time of a log entry, or delete it (F13). Plain forms: no JavaScript needed. */
export default async function EditEntryPage({ params, searchParams }: Props) {
  const session = await requireOnboarded();
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const entry = await getMyLog(session, id);
  if (!entry) notFound();
  const next = sp.from === "scan" && entry.scanId ? `/scans/${entry.scanId}` : "/insights";
  const unitText = entry.kind === "drink" ? "ml" : "g";
  const packs = Math.round((entry.quantity / packUnit(entry.packSize)) * 1000) / 1000;
  const aligned = Math.abs(packs * 4 - Math.round(packs * 4)) < 1e-6;
  const now = new Date();
  const error = logError(sp.e);

  return (
    <div className={s.page}>
      <div className={s.stack}>
        <p className={s.kicker}>Edit entry</p>
        <h1 className={s.h1}>{entry.productName}</h1>
        <p className={s.lead}>
          {amountLabel(entry.quantity, entry.packSize, entry.kind)} · Sugar {formatNutrient(entry.sugarsG, "g", false)} · Salt{" "}
          {formatNutrient(entry.saltG, "g", false)} · {formatNutrient(entry.energyKcal, "kcal", false)}
        </p>
      </div>
      {error && (
        <p role="alert" className={f.error}>
          {error}
        </p>
      )}

      <form method="post" action={`/api/log/${entry.id}`} className={f.form}>
        <input type="hidden" name="_action" value="update" />
        <input type="hidden" name="next" value={next} />
        <label className={f.field} htmlFor="edit-packs">
          {hasPackSize(entry.packSize) ? `How much? (packs of ${entry.packSize} ${unitText})` : `How much? (in 100 ${unitText} portions)`}
          <span className={l.stepper}>
            <input
              id="edit-packs"
              name="packs"
              type="number"
              inputMode="decimal"
              className={f.input}
              min={aligned ? PACK_STEP : 0.001}
              max={MAX_PACKS}
              step={aligned ? PACK_STEP : "any"}
              defaultValue={String(packs)}
              required
            />
          </span>
          <span className={f.hint}>In quarter steps, up to {MAX_PACKS}.</span>
        </label>
        <label className={f.field} htmlFor="edit-time">
          When did you eat it? <span className={f.hint}>Nigerian time.</span>
          <input
            id="edit-time"
            name="eatenAt"
            type="datetime-local"
            className={f.input}
            defaultValue={toLocalInput(entry.eatenAt)}
            min={toLocalInput(new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000))}
            max={toLocalInput(new Date(now.getTime() + 60_000))}
            required
          />
        </label>
        <button type="submit" className={s.btn}>
          Save changes
        </button>
      </form>

      <form method="post" action={`/api/log/${entry.id}`} className={s.listForm}>
        <input type="hidden" name="_action" value="delete" />
        <input type="hidden" name="next" value={next} />
        <button type="submit" className={f.danger}>
          Delete entry
        </button>
      </form>
      <Link href={next}>Cancel</Link>
      <p className={s.note}>Estimates are worked out again from the label when you change the amount. Product information, not medical advice.</p>
    </div>
  );
}
