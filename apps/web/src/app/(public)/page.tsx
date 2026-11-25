import Link from "next/link";
import { Notice } from "@/components/notice";
import { PublicBar } from "@/components/public-bar";
import s from "@/components/ui.module.css";
import type { SearchParams } from "./auth-shell";
import w from "./welcome.module.css";

const FEATURES = [
  { text: "Allergy and “may contain” checks", icon: "M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7z" },
  { text: "Sugar, salt and fat at a glance", icon: "M4 20V10M10 20V4M16 20v-7M22 20H2" },
  { text: "Better options sold in Nigeria", icon: "M5 12l5 5L20 7" },
] as const;

export default async function WelcomePage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  return (
    <main id="main" className={w.welcome}>
      <PublicBar />
      <div className={w.hero}>
        <div className={w.top}>
          <p className={w.eyebrow}>
            <span className={w.eyebrowDot} aria-hidden="true" />
            Food checks for your health needs
          </p>
          <h1 className={w.title}>
            Know what&apos;s in your food <span className={w.titleAccent}>before you buy it.</span>
          </h1>
          <p className={w.heroLead}>
            Scan a packaged product. NutriLens checks it against your health needs and suggests better options sold in Nigeria.
          </p>
          <Notice m={sp.m} />
          <div className={w.actions}>
            <Link className={s.btn} href="/sign-up">
              Create an account
            </Link>
            <Link className={s.btnSecondary} href="/sign-in">
              Sign in
            </Link>
            <Link className={s.btnSecondary} href="/browse">
              Try as a guest
            </Link>
          </div>
          <p className={w.disclaimer}>NutriLens gives product information, not medical advice.</p>
          <ul className={w.features}>
            {FEATURES.map((f) => (
              <li key={f.text} className={w.feature}>
                <span className={w.featureIcon} aria-hidden="true">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <path d={f.icon} />
                  </svg>
                </span>
                {f.text}
              </li>
            ))}
          </ul>
        </div>

        {/* Illustration of a result. Hidden from assistive tech: it repeats the copy beside it. */}
        <div className={w.preview} aria-hidden="true">
          <span className={`${w.orb} ${w.orbA}`} />
          <span className={`${w.orb} ${w.orbB}`} />
          <div className={w.previewCard}>
            <div className={w.previewHead}>
              <div>
                <p className={w.previewKicker}>Example · Instant noodles · 70 g</p>
                <p className={w.previewName}>Chicken instant noodles</p>
              </div>
              <span className={`${w.previewPill} ${w.pillWarn}`}>Example</span>
            </div>
            <div className={w.previewVerdict}>
              <div>
                <p className={w.previewKicker}>For your profile</p>
                <p className={w.previewVerdictLabel}>Not suitable</p>
              </div>
              <p className={w.previewScore}>12%</p>
            </div>
            <div className={w.previewRows}>
              <div className={w.previewRow}>
                <span>Salt</span>
                <span className={`${w.previewPill} ${w.pillBad}`}>High</span>
              </div>
              <div className={w.previewRow}>
                <span>Saturated fat</span>
                <span className={`${w.previewPill} ${w.pillWarn}`}>Medium</span>
              </div>
              <div className={w.previewRow}>
                <span>Sugar</span>
                <span className={`${w.previewPill} ${w.pillGood}`}>Low</span>
              </div>
            </div>
          </div>
          <div className={w.previewAlt}>
            <div>
              <p className={w.previewAltTitle}>Better option</p>
              <p className={w.previewKicker}>Same category, checked for you</p>
            </div>
            <span className={w.previewAltScore}>86%</span>
          </div>
        </div>
      </div>
      <nav aria-label="Legal" className={w.legal}>
        <Link href="/privacy">Privacy policy</Link>
        <Link href="/terms">Terms of use</Link>
        <Link href="/disclosure">Partner disclosure</Link>
      </nav>
    </main>
  );
}
