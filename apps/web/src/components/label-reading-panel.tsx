import { ActionForm } from "./action-form";
import f from "./forms.module.css";
import s from "./ui.module.css";

type State = { error: string; message?: string };
type Action = (prev: State, form: FormData) => Promise<State>;

export interface ReadingView {
  language: string;
  status: "machine" | "confirmed" | "rejected";
  isIngredientList: boolean;
  ingredientsEn: string;
  mayContainEn: string;
  confidence: number;
  notes: string;
  model: string;
}

/**
 * Staff's view of a label NutriLens can't read itself: the text on record next to its English
 * reading, to compare with the pack, correct and confirm. Until it is confirmed the product
 * stays "not fully checked" for people with allergies and is never offered as an option.
 */
export function LabelReadingPanel({
  original,
  mayContain,
  unreadableAs,
  reading,
  canRead,
  onRead,
  onConfirm,
  onReject,
}: {
  original: string;
  mayContain: string;
  /** The language the rules engine thinks the stored list is in, when it can't read it. */
  unreadableAs: string | null;
  reading: ReadingView | null;
  /** A reader is configured (LABEL_READER). */
  canRead: boolean;
  onRead: Action;
  onConfirm: Action;
  onReject: Action;
}) {
  if (!reading && !unreadableAs) return null;
  return (
    <section className={s.card} aria-labelledby="reading">
      <h2 id="reading" className={s.cardTitle}>
        Ingredient list in English
      </h2>
      {unreadableAs && reading?.status !== "confirmed" && (
        <p className={s.note}>
          The list on record is in {unreadableAs}, so it can&apos;t be checked against allergies. People who declared one see &ldquo;Not enough data&rdquo; for
          this product, and it is never offered as an option.
        </p>
      )}
      <p className={f.hint}>On record:</p>
      <p>{original}</p>
      {mayContain && <p className={s.note}>May contain, on record: {mayContain}</p>}

      {!reading &&
        (canRead ? (
          <ActionForm action={onRead} submitLabel="Read this label" secondary />
        ) : (
          <p className={s.note}>No label reader is configured (LABEL_READER), so there is no English reading yet. Edit the product to type the list in English.</p>
        ))}

      {reading?.status === "rejected" && <p className={s.note}>The machine reading of this text was rejected. Edit the product to type the list in English.</p>}

      {reading && reading.status !== "rejected" && !reading.isIngredientList && (
        <>
          <p className={s.note}>
            The reader says this isn&apos;t a food ingredient list{reading.notes ? `: ${reading.notes}` : "."} Reject it, then edit the product to clear or replace
            the text.
          </p>
          <ActionForm action={onReject} submitLabel="Reject this reading" secondary />
        </>
      )}

      {reading && reading.status !== "rejected" && reading.isIngredientList && (
        <>
          <p className={s.note}>
            {reading.status === "confirmed"
              ? `Translated from ${reading.language} and confirmed. Results are read from this English list.`
              : `Machine translation from ${reading.language} (${reading.model}, confidence ${Math.round(reading.confidence * 100)}%). Compare it with the pack, correct it if needed, then confirm. Check every allergen word.`}
          </p>
          {reading.notes && reading.status === "machine" && <p className={f.error}>Reader&apos;s note: {reading.notes}</p>}
          <ActionForm action={onConfirm} submitLabel={reading.status === "confirmed" ? "Save correction" : "Confirm against the pack"}>
            <label className={f.field}>
              Ingredients in English
              <textarea className={f.input} name="ingredientsEn" rows={5} maxLength={6000} defaultValue={reading.ingredientsEn} required />
            </label>
            <label className={f.field}>
              May contain, in English (leave empty if none)
              <input className={f.input} name="mayContainEn" maxLength={600} defaultValue={reading.mayContainEn} />
            </label>
          </ActionForm>
          {reading.status === "machine" && <ActionForm action={onReject} submitLabel="Reject this reading" secondary />}
        </>
      )}
    </section>
  );
}
