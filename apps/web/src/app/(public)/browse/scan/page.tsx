import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { barcodeProblemText, parseBarcode } from "@nutrilens/rules";
import f from "@/components/forms.module.css";
import { NotFoundProduct } from "@/components/not-found-product";
import { PublicBar } from "@/components/public-bar";
import { Scanner } from "@/components/scanner";
import s from "@/components/ui.module.css";
import { track } from "@/server/analytics";
import { barcodeRemoved, lookupBarcode, recordInvalidBarcode } from "@/server/catalogue";
import { clientIp, rateLimit } from "@/server/ops";

export const metadata: Metadata = { title: "Scan a barcode", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * Guest barcode lookup. `?barcode=` (from the scanner or the no-JavaScript form) → the public
 * product page, or a "not found" state. Rate-limited per IP because it can call Open Food Facts.
 */
export default async function GuestScanPage({ searchParams }: Props) {
  const sp = await searchParams;
  const raw = typeof sp.barcode === "string" ? sp.barcode.slice(0, 80) : "";
  let problem: string | null = null;
  let missing: string | null = typeof sp.missing === "string" && /^\d{8,14}$/.test(sp.missing) ? sp.missing : null;
  let limited = false;

  // A product's name typed in the same box (scanner.tsx).
  if (/\p{L}/u.test(raw)) redirect(`/browse?q=${encodeURIComponent(raw.trim())}`);
  if (raw) {
    const parsed = parseBarcode(raw);
    if (!parsed.ok) {
      problem = barcodeProblemText(parsed.problem);
      track("guest_scan.lookup.invalid");
      await recordInvalidBarcode();
    } else if (!(await rateLimit(`lookup:${await clientIp()}`, 120, 60))) {
      limited = true;
      track("guest_scan.rate_limited");
    } else {
      const found = await lookupBarcode(parsed.gtin);
      // A counter per outcome only (docs/analytics.md): never the barcode or who looked.
      track(found ? `guest_scan.lookup.${found.outcome}` : "guest_scan.lookup.miss");
      if (found) redirect(`/p/${found.product.id}`);
      missing = parsed.gtin;
    }
  }

  return (
    <main id="main" className={s.page}>
      <PublicBar />
      <h1 className={s.h1}>Scan a barcode</h1>
      {missing && <NotFoundProduct barcode={missing} searchHref="/browse" removed={await barcodeRemoved(missing)} />}
      {problem && (
        <p role="alert" className={f.error}>
          {problem}
        </p>
      )}
      {limited && (
        <p role="alert" className={f.error}>
          Too many lookups in a short time. Wait a minute and try again.
        </p>
      )}
      <Scanner mode="guest" />
      <p className={s.note}>The camera picture stays on your phone; only the barcode number is sent.</p>
    </main>
  );
}
