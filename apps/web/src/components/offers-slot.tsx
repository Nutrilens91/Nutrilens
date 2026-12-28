import type { CatalogueProduct } from "@/lib/catalogue-types";
import { COMMISSION_NOTE, formatNaira, offersForProduct, type PublicOffer } from "@/server/offers";
import { ResultRow } from "./result-row";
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
/** `row`: on the result page, one row of the reference list. */
export async function OffersSlot({ product, row = false }: { product: CatalogueProduct; row?: boolean }) {
  const offers = await offersForProduct(product.id);
  if (!offers.length) return null;
  // Cheapest first (offersForProduct).
  if (row)
    return (
      <ResultRow title="Where to buy" fact={`From ${formatNaira(offers[0]!.priceKobo)}`}>
        <p className={s.note}>Prices from partner shops, cheapest first. Choosing a shop doesn&apos;t change your result.</p>
        <OfferList offers={offers} />
      </ResultRow>
    );
  return (
    <section className={s.card} aria-labelledby="offers-title">
      <h2 id="offers-title" className={s.cardTitle}>
        Where to buy
      </h2>
      <p className={s.note}>Prices from partner shops, cheapest first. Choosing a shop doesn&apos;t change your result.</p>
      <OfferList offers={offers} />
    </section>
  );
}

/**
 * Buy links on an option card (fix list 2026-11-28 P0-2: "show offers on the alternatives cards
 * as well as the scanned product, since that is where users decide to switch"). The two cheapest,
 * with the same disclosure step. Joined after ranking, so the options' order never depends on it.
 */
export async function OptionOffers({ productId, name }: { productId: string; name: string }) {
  const offers = (await offersForProduct(productId)).slice(0, 2);
  if (!offers.length) return null;
  return (
    <div className={o.option} role="group" aria-label={`Where to buy ${name}`}>
      <p className={s.note}>Where to buy {name}</p>
      <OfferList offers={offers} />
    </div>
  );
}

function OfferList({ offers }: { offers: PublicOffer[] }) {
  return (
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
  );
}
