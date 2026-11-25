import Link from "next/link";
import { track } from "@/server/analytics";
import { searchOff } from "@/server/off-search";
import { OffAttribution } from "./product-panels";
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
}: {
  q: string;
  exclude: string[];
  mode: "guest" | "user";
  scanHref: string;
  includeForeign?: boolean;
}) {
  const found = await searchOff(q, exclude);
  // A hit with no country of sale is never shown, and one not listed for Nigeria only when the
  // person asked for products from elsewhere (fix plan P1-01, P1-02).
  const r = "unavailable" in found ? found : { hits: found.hits.filter((h) => h.taggedNigeria || (includeForeign && h.countries.length > 0)) };
  if ("unavailable" in r) {
    track("search.off.unavailable");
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
              <span>
                <span className={s.listTitle}>{h.name}</span>
                <br />
                <span className={s.listSub}>
                  {h.brand ? <>{h.brand} · </> : null}
                  {where}
                </span>
              </span>
              <span className={s.row3}>
                <span className={s.badgeOff}>Community data</span>
              </span>
            </>
          );
          return mode === "guest" ? (
            // No prefetch: following the link imports the product, so only a real tap may do it.
            <Link key={h.gtin} href={`/browse/scan?barcode=${h.gtin}`} prefetch={false} rel="nofollow" className={s.listItem}>
              {body}
            </Link>
          ) : (
            <form key={h.gtin} method="post" action="/api/scans" className={s.listForm}>
              <input type="hidden" name="barcode" value={h.gtin} />
              <input type="hidden" name="method" value="search" />
              <button type="submit" className={s.listButton}>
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
