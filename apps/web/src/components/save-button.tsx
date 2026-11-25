import s from "./ui.module.css";

/**
 * Save / unsave a product (F15). A plain form post, so it works without JavaScript; the
 * server sends the person back to `next` (an allow-listed path).
 */
export function SaveButton({ productId, saved, next }: { productId: string; saved: boolean; next: string }) {
  return (
    <form method="post" action="/api/saved" className={s.listForm}>
      <input type="hidden" name="productId" value={productId} />
      <input type="hidden" name="action" value={saved ? "remove" : "save"} />
      <input type="hidden" name="next" value={next} />
      <button type="submit" className={s.btnSecondary} aria-pressed={saved}>
        {saved ? "Saved ✓ (remove)" : "Save product"}
      </button>
    </form>
  );
}
