import type { Metadata } from "next";
import Link from "next/link";
import { barcodeProblemText, type BarcodeProblem } from "@nutrilens/rules";
import f from "@/components/forms.module.css";
import { NotFoundProduct as NotFound } from "@/components/not-found-product";
import { Scanner } from "@/components/scanner";
import s from "@/components/ui.module.css";
import { redirect } from "next/navigation";
import { barcodeRemoved } from "@/server/catalogue";
import { getSession, requireOnboarded } from "@/server/session";

export const metadata: Metadata = { title: "Scan a barcode", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const PROBLEMS = new Set<BarcodeProblem>(["empty", "not_digits", "length", "check_digit"]);

export default async function ScanPage({ searchParams }: Props) {
  const sp = await searchParams;
  // A stale session cookie sent a guest here from /browse/scan (proxy.ts): back to guest scan.
  if (!(await getSession())) redirect("/browse/scan?guest=1");
  await requireOnboarded();
  const missing = typeof sp.missing === "string" && /^\d{8,14}$/.test(sp.missing) ? sp.missing : null;
  const problem = typeof sp.e === "string" && PROBLEMS.has(sp.e as BarcodeProblem) ? (sp.e as BarcodeProblem) : null;

  return (
    <div className={s.page}>
      <h1 className={s.h1}>Scan a barcode</h1>
      {missing && <NotFound barcode={missing} searchHref="/search" removed={await barcodeRemoved(missing)} />}
      {problem && (
        <p role="alert" className={f.error}>
          {barcodeProblemText(problem)}
        </p>
      )}
      {sp.e === "rate" && (
        <p role="alert" className={f.error}>
          Too many lookups in a short time. Wait a minute and try again.
        </p>
      )}
      <Scanner mode="user" />
      <p className={s.note}>
        The camera picture stays on your phone; only the barcode number is sent. <Link href="/search">Search by name instead</Link>
      </p>
      <p className={s.note}>
        No barcode, or not found? <Link href="/scan/label">Check it from a photo of the label</Link>
      </p>
    </div>
  );
}
