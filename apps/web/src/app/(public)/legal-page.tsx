import Link from "next/link";
import { PublicBar } from "@/components/public-bar";
import s from "@/components/ui.module.css";
import { LEGAL_DOCS, type LegalDocId } from "@/lib/legal";

/**
 * Shared frame for /privacy, /terms and /disclosure. While a document is a draft
 * (src/lib/legal.ts), a visible notice says so at the top. Placeholders in [square brackets]
 * are facts only the company can supply; they must all be gone before status becomes "final".
 */
export function LegalPage({ id, children }: { id: LegalDocId; children: React.ReactNode }) {
  const doc = LEGAL_DOCS[id];
  return (
    <main id="main" className={s.page}>
      <PublicBar />
      <h1 className={s.h1}>{doc.title}</h1>
      {doc.status === "draft" && (
        <p className={s.banner} role="note">
          <strong>Draft — under legal review.</strong> This text has not been approved yet and may change before NutriLens launches. Items in
          [square brackets] are still to be filled in.
        </p>
      )}
      <p className={s.note}>
        Version {doc.version} · last updated {doc.lastUpdated}
      </p>
      {children}
      <p className={s.note}>
        Related: {id !== "privacy" && <Link href="/privacy">Privacy policy</Link>} {id !== "terms" && <Link href="/terms">Terms of use</Link>}{" "}
        {id !== "disclosure" && <Link href="/disclosure">Partner disclosure</Link>}
      </p>
    </main>
  );
}
