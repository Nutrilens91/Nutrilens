import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import f from "@/components/forms.module.css";
import { OffAttribution } from "@/components/product-panels";
import s from "@/components/ui.module.css";
import { snapshotStatus } from "@/server/catalogue";
import { catalogueCounts } from "@/server/catalogue-counts";
import { config } from "@/server/config";
import { searchOff } from "@/server/off-search";
import { NIGERIA_SNAPSHOT, POPULAR_SNAPSHOT } from "@/server/popular-seed";
import { requireStaff } from "@/server/session";
import { importOffBarcodes, seedSnapshots } from "./actions";

export const metadata: Metadata = { title: "Add from Open Food Facts", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * Adding products from Open Food Facts (worldwide). Imports are unverified: they show with the
 * "not yet checked" note and are never offered as verified alternatives until staff complete and
 * verify them in the editor (four-eyes). Near-complete ones can appear in the separate,
 * labelled "not yet verified" tier of healthier options (rules: unverifiedOptions). Products OFF doesn't have go through New product or Import.
 */
export default async function AdminOffPage({ searchParams }: Props) {
  const session = await requireStaff();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.slice(0, 80).trim() : "";
  // `?barcodes=` (from the dashboard's most-scanned misses) prefills the import box; digits and separators only.
  const barcodes = typeof sp.barcodes === "string" ? sp.barcodes.replace(/[^\d\s,]/g, "").slice(0, 800) : "";

  const [{ total, inCatalogue }, counts] = await Promise.all([snapshotStatus(), catalogueCounts()]);
  const found = q && config.off.enabled ? await searchOff(q) : null;

  return (
    <div className={s.page}>
      <h1 className={s.h1}>Add from Open Food Facts</h1>
      <p className={s.lead}>
        Products come in <strong>unverified</strong>, often with missing details. Open one in{" "}
        <Link href="/admin/products">Products</Link> to fill in what&apos;s missing from the pack and mark it verified; a second
        reviewer approves. Products Open Food Facts doesn&apos;t have: <Link href="/admin/products/new">New product</Link> or{" "}
        <Link href="/admin/import">CSV import</Link>.
      </p>
      {!config.off.enabled && (
        <p role="alert" className={s.banner}>
          Open Food Facts is turned off on this server (OFF_DISABLED=1). Search and barcode import won&apos;t work; seeding still does.
        </p>
      )}

      <section className={s.card} aria-labelledby="search">
        <h2 id="search" className={s.cardTitle}>
          Search Open Food Facts
        </h2>
        <form method="get" className={f.form} role="search">
          <label className={f.field}>
            Product or brand (any country)
            <input className={f.input} name="q" defaultValue={q} maxLength={80} />
          </label>
          <button type="submit" className={s.btnSecondary}>
            Search
          </button>
        </form>
        {found && "unavailable" in found && <p className={s.note}>Open Food Facts search is busy or not answering. Try again in a minute.</p>}
        {found && "hits" in found && !found.hits.length && <p className={s.note}>Nothing found for &ldquo;{q}&rdquo;.</p>}
        {found && "hits" in found && found.hits.length > 0 && (
          <div className={s.stack}>
            {found.hits.map((h) => (
              <div key={h.gtin} className={s.listItem}>
                <span>
                  <span className={s.listTitle}>{h.name}</span>
                  <br />
                  <span className={s.listSub}>
                    {h.brand ? `${h.brand} · ` : ""}
                    <span className={s.mono}>{h.gtin}</span> · {h.taggedNigeria ? "Listed for Nigeria" : h.countries.join(", ") || "Country not listed"}
                  </span>
                </span>
                <ActionForm action={importOffBarcodes} submitLabel="Import" secondary>
                  <input type="hidden" name="barcodes" value={h.gtin} />
                </ActionForm>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className={s.card} aria-labelledby="barcodes">
        <h2 id="barcodes" className={s.cardTitle}>
          Import by barcode
        </h2>
        <ActionForm action={importOffBarcodes} submitLabel="Import">
          <label className={f.field}>
            Barcodes, up to 50, separated by spaces, commas or new lines
            <textarea className={f.input} name="barcodes" rows={4} defaultValue={barcodes} />
          </label>
        </ActionForm>
      </section>

      <section className={s.card} aria-labelledby="snapshots">
        <h2 id="snapshots" className={s.cardTitle}>
          Snapshots
        </h2>
        <p className={s.note}>
          Popular products (curated): {POPULAR_SNAPSHOT.products.length}, fetched {POPULAR_SNAPSHOT.fetchedAt}. Nigeria (tagged Nigeria,
          barcode prefix 615 and brands sold here, incomplete ones included): {NIGERIA_SNAPSHOT.products.length}, fetched{" "}
          {NIGERIA_SNAPSHOT.fetchedAt}.
        </p>
        <p className={s.note}>
          Snapshot barcodes already imported: <strong>{inCatalogue}</strong> of {total}. This counts snapshot barcodes with any product record,
          including rejected and merged ones; it is not the size of the catalogue. For that, see{" "}
          <Link href="/admin/coverage">Coverage</Link> ({counts.live} live products, {counts.packChecked} checked against the pack).
        </p>
        <p className={s.note}>
          To refresh the Nigeria snapshot, run <span className={s.mono}>npm run catalogue:fetch-nigeria -w @nutrilens/web</span> and
          deploy.
        </p>
        {session.role === "admin" ? (
          <ActionForm action={seedSnapshots} submitLabel={`Seed ${total - inCatalogue} missing product(s)`} secondary />
        ) : (
          <p className={s.note}>Seeding is for admins.</p>
        )}
      </section>
      <OffAttribution href={null} />
    </div>
  );
}
