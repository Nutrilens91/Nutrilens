import { SLOT_TEXT } from "@/lib/submission-text";
import type { PhotoRef } from "@/server/catalogue-admin";
import s from "./ui.module.css";

/**
 * Label photos for a pack check (pending issues after Retest 4, F2, F3): the photos sent in with
 * Add a product for this product or barcode. Staff pages only (photos are served to staff).
 */
export function LabelPhotos({ photos, open = false, barcode }: { photos: PhotoRef[]; open?: boolean; barcode?: string | null }) {
  return (
    <details className={s.card} open={open}>
      <summary className={s.cardTitle}>Label photos ({photos.length})</summary>
      {photos.length === 0 ? (
        <p className={s.note}>
          No photos on record{barcode ? ` for barcode ${barcode}` : ""}. Check against a pack bought in Nigeria, or ask for photos through Add a product.
        </p>
      ) : (
        <div className={s.photos}>
          {photos.map((p) => (
            <figure key={p.id} className={s.photo}>
              {/* eslint-disable-next-line @next/next/no-img-element -- private, staff-only photo route */}
              <img src={`/api/photos/${p.id}`} alt={`${SLOT_TEXT[p.slot] ?? "Label"} photo`} width={p.width} height={p.height} loading="lazy" />
              <figcaption className={s.note}>{SLOT_TEXT[p.slot] ?? "Photo"}</figcaption>
            </figure>
          ))}
        </div>
      )}
    </details>
  );
}
