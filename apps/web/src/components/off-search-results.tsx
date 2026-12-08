import Link from "next/link";
import { track } from "@/server/analytics";
import { searchOff } from "@/server/off-search";
import { OffAttribution, ResultThumb } from "./product-panels";
import s from "./ui.module.css";

/**
 * "Also in Open Food Facts" (F7): worldwide name-search candidates shown under our own
 * results. Opening one runs the barcode lookup, which imports it as unverified (D4): guests
 * go to /browse/scan, signed-in people post a "search" scan. Rendered inside <Suspense>, so a
 * slow OFF never delays our own results.
 */
export async function OffSearchResults({
  q,
  exclude,
  mode,
  scanHref,
  includeForeign = false,
  localCount = 0,
}: {
  q: string;
  exclude: string[];
  mode: "guest" | "user";
  scanHref: string;
  includeForeign?: boolean;
  /** Our own results shown above: with some, a busy Open Food Facts isn't worth a notice. */
  localCount?: number;
}) {
  const found = await searchOff(q, exclude);
  // A hit with no country of sale is never shown, and one not listed for Nigeria only when the
  // person asked for products from elsewhere (fix plan P1-01, P1-02).
  const r = "unavailable" in found ? found : { hits: found.hits.filter((h) => h.taggedNigeria || (includeForeign && h.countries.length > 0)) };
  if ("unavailable" in r) {
    track("search.off.unavailable");
    // "Open Food Facts search is busy" appeared on 3 of 7 searches (fix list 2026-11-28): only
    // say so when we have nothing of our own to show.
    if (localCount > 0) return null;
    return (
      <p className={s.note} role="status">
        {r.unavailable === "busy" ? "Open Food Facts search is busy." : "Open Food Facts search isn't answering."} Try again in a minute,
        or <Link href={scanHref}>scan the barcode</Link>.
      </p>
    );
  }
  track(r.hits.length ? "search.off.shown" : "search.off.none");
  if (!r.hits.length) return null;

  return (
    <section className={s.stack} aria-labelledby="off-results">
      <h2 id="off-results" className={s.cardTitle}>
        Also found in Open Food Facts
      </h2>
      <p className={s.note}>
        Not in our catalogue yet. Opening one adds it, unchecked.
        {includeForeign ? " Products from other countries are included: recipes and pack sizes can differ from what's sold in Nigeria." : " Only products listed as sold in Nigeria are shown."}
      </p>
      <div className={s.cardGrid}>
        {r.hits.map((h) => {
          const where = h.taggedNigeria ? "Listed for Nigeria" : `Not sold in Nigeria · sold in ${h.countries.join(", ")}`;
          const body = (
            <>
              <ResultThumb name={h.name} src={null} />
              <span className={s.resultBody}>
                <span className={s.listTitle}>{h.name}</span>
                <span className={s.listSub}>
                  {h.brand ? <>{h.brand} · </> : null}
                  {where}
                </span>
              </span>
              <span className={s.resultLabels}>
                <span className={s.badgeOff}>Community data</span>
              </span>
            </>
          );
          return mode === "guest" ? (
            // No prefetch: following the link imports the product, so only a real tap may do it.
            <Link key={h.gtin} href={`/browse/scan?barcode=${h.gtin}`} prefetch={false} rel="nofollow" className={s.resultItem}>
              {body}
            </Link>
          ) : (
            <form key={h.gtin} method="post" action="/api/scans" className={s.listForm}>
              <input type="hidden" name="barcode" value={h.gtin} />
              <input type="hidden" name="method" value="search" />
              <button type="submit" className={s.resultButton}>
                {body}
              </button>
            </form>
          );
        })}
      </div>
      <OffAttribution href={null} />
    </section>
  );
}
