import type { CatalogueProduct } from "@/lib/catalogue-types";
import { COMMISSION_NOTE, formatNaira, offersForProduct } from "@/server/offers";
import o from "./offers-slot.module.css";
import s from "./ui.module.css";

/**
 * Where partner offers appear on a result or product page (F11). Rendered AFTER ranking:
 * nothing here can influence the assessment or the alternatives (C1). Reads no session or
 * cookies, so it is safe on public pages.
 *
 * Each offer opens a disclosure step (C3) before the outbound link. The link goes to
 * /go/[offerId], which follows only the stored partner URL (C4). Plain <a>, not <Link>, so
 * nothing prefetches it.
 */
export async function OffersSlot({ product }: { product: CatalogueProduct }) {
  const offers = await offersForProduct(product.id);
  if (!offers.length) return null;
  return (
    <section className={s.card} aria-labelledby="offers-title">
      <h2 id="offers-title" className={s.cardTitle}>
        Where to buy
      </h2>
      <p className={s.note}>Prices from partner shops, cheapest first. Choosing a shop doesn&apos;t change your result.</p>
      <ul className={o.list}>
        {offers.map((offer) => (
          <li key={offer.id} className={o.item}>
            <details className={o.details}>
              <summary className={o.summary}>
                <span className={o.partner}>{offer.partnerName}</span>
                <span className={o.price}>{formatNaira(offer.priceKobo)}</span>
              </summary>
              <div className={o.sheet} role="group" aria-label={`Before you go to ${offer.partnerName}`}>
                <p className={o.sheetTitle}>You&apos;re leaving NutriLens for {offer.partnerName}.</p>
                <p>{offer.disclosure}</p>
                <p>{COMMISSION_NOTE}</p>
                <a className={s.btn} href={`/go/${offer.id}`} rel="nofollow sponsored noopener">
                  Continue to {offer.partnerName}
                </a>
              </div>
            </details>
            <p className={s.note}>
              Price as of {offer.asOf.toLocaleDateString("en-NG", { dateStyle: "medium", timeZone: "Africa/Lagos" })}. The partner&apos;s checkout
              price is final.
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
