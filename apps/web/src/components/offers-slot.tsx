import type { CatalogueProduct } from "@/lib/catalogue-types";
import { shopSearchLinks, shopSearchWords, type ShopSearchLink } from "@/lib/shop-search";
import { config } from "@/server/config";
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
 *
 * A product with no stored offer is still sold somewhere (owner's decision, 2027-01-02): the big
 * online shops stand in as where to buy it, each opening that shop's search for the product
 * (lib/shop-search.ts). The same step as an offer: the shopper confirms, then leaves. No price is
 * shown, because NutriLens pulls no data from the shops.
 */
/** `row`: on the result page, one row of the reference list. */
export async function OffersSlot({ product, row = false }: { product: CatalogueProduct; row?: boolean }) {
  const offers = await offersForProduct(product.id);
  if (!offers.length) {
    const links = config.shopSearch ? shopSearchLinks(product.brand, product.name) : [];
    if (!links.length) return null;
    const words = shopSearchWords(product.brand, product.name);
    if (row)
      return (
        <ResultRow title="Where to buy" fact={links.map((l) => l.shop).join(", ")}>
          <p className={s.note}>{STORES_NOTE}</p>
          <StoreList links={links} words={words} />
        </ResultRow>
      );
    return (
      <section className={s.card} aria-labelledby="offers-title">
        <h2 id="offers-title" className={s.cardTitle}>
          Where to buy
        </h2>
        <p className={s.note}>{STORES_NOTE}</p>
        <StoreList links={links} words={words} />
      </section>
    );
  }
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
export async function OptionOffers({ productId, name, brand }: { productId: string; name: string; brand?: string | null }) {
  const offers = (await offersForProduct(productId)).slice(0, 2);
  if (!offers.length) {
    const links = config.shopSearch ? shopSearchLinks(brand, name) : [];
    if (!links.length) return null;
    return (
      <div className={o.option} role="group" aria-label={`Where to buy ${name}`}>
        <p className={s.note}>Where to buy {name}</p>
        <StoreList links={links} words={shopSearchWords(brand, name)} />
      </div>
    );
  }
  return (
    <div className={o.option} role="group" aria-label={`Where to buy ${name}`}>
      <p className={s.note}>Where to buy {name}</p>
      <OfferList offers={offers} />
    </div>
  );
}

const STORES_NOTE = "Online shops that deliver in Nigeria. Choosing a shop doesn't change your result.";

/**
 * The big online shops, each behind the same confirm step as an offer. `words`: what the shop
 * is searched for, shown so the shopper knows what they will land on.
 */
function StoreList({ links, words }: { links: ShopSearchLink[]; words: string }) {
  return (
    <ul className={o.list}>
      {links.map((l) => (
        <li key={l.shop} className={o.item}>
          <details className={o.details}>
            <summary className={o.summary}>
              <span className={o.partner}>{l.shop}</span>
              <span className={o.find}>Find it there</span>
            </summary>
            <div className={o.sheet} role="group" aria-label={`Before you go to ${l.shop}`}>
              <p className={o.sheetTitle}>You&apos;re leaving NutriLens for {l.shop}.</p>
              <p>
                This opens {l.shop}&apos;s search for &ldquo;{words}&rdquo;. The price, stock and delivery are {l.shop}&apos;s. Check that the pack is
                the same product and size before you pay.
              </p>
              {/* The referrer would tell the shop which result page the shopper came from. */}
              <a className={s.btn} href={l.href} rel="nofollow noopener noreferrer">
                Continue to {l.shop}
              </a>
            </div>
          </details>
        </li>
      ))}
    </ul>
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
