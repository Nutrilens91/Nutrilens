import Link from "next/link";
import s from "@/components/ui.module.css";
import w from "./welcome.module.css";

/** Shared frame for the sign-in / sign-up pages: a glass card, with a brand panel on wide screens. */
export function AuthShell({ title, lead, children }: { title: string; lead?: string; children: React.ReactNode }) {
  return (
    <main id="main" className={w.authPage}>
      <div className={w.authFrame}>
        <div className={w.auth}>
          <Link href="/" className={w.back}>
            ← NutriLens
          </Link>
          <h1 className={s.h1}>{title}</h1>
          {lead && <p className={s.lead}>{lead}</p>}
          {children}
        </div>
        <aside className={w.authAside} aria-hidden="true">
          <p className={w.authAsideTitle}>Know what&apos;s in your food before you buy it.</p>
          <p className={w.authAsideText}>
            Scan a packaged product and NutriLens checks it against your allergies and health needs, then suggests better options
            sold in Nigeria.
          </p>
          <div className={w.authQuote}>
            <p className={w.authQuoteTitle}>Ranked by fit, never by commission</p>
            <p>Alternatives come from the same category, pass every check for your profile, and say how far their data was checked.</p>
          </div>
        </aside>
      </div>
    </main>
  );
}

export type SearchParams = Promise<Record<string, string | string[] | undefined>>;
