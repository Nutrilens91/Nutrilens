import type { Metadata } from "next";
import { redirect } from "next/navigation";
import f from "@/components/forms.module.css";
import { NeedsEditor } from "@/components/needs-editor";
import { Notice } from "@/components/notice";
import s from "@/components/ui.module.css";
import { getMe, getMyNeeds } from "@/server/dal";
import { requireSession } from "@/server/session";
import { wordInterpreterProvider } from "@/server/word-interpreter";

export const metadata: Metadata = { title: "Set up NutriLens", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * Onboarding (F3/F4):
 *   1. confirm 18+ (required: loophole P5)
 *   2. consent to storing health data — unticked by default, "Not now" allowed (P1/P2)
 *   3. health needs (only with consent)
 */
export default async function OnboardingPage({ searchParams }: Props) {
  const session = await requireSession();
  if (session.onboarded) redirect("/home");
  const me = await getMe(session);
  if (!me) redirect("/sign-in");
  const sp = await searchParams;
  const step = !me.ageConfirmed ? 1 : !me.consent.active ? 2 : 3;
  // Named, not numbered: people often arrive with the first steps already done, and "Step 3 of 3"
  // as the first screen read as broken (fix plan P4-05).
  const STEP_NAME = { 1: "Age check", 2: "Your consent", 3: "Your health needs" } as const;

  return (
    <main id="main" className={s.pageNarrow}>
      <p className={s.kicker}>Setting up NutriLens · {STEP_NAME[step]}</p>
      <Notice e={sp.e} />

      {step === 1 && (
        <>
          <h1 className={s.h1}>Before we start</h1>
          <form method="post" action="/api/me/age" className={f.form}>
            <label className={f.check}>
              <input type="checkbox" name="adult" value="yes" required />
              <span className={f.checkText}>I am 18 or older.</span>
            </label>
            <button className={s.btn} type="submit">
              Continue
            </button>
          </form>
        </>
      )}

      {step === 2 && (
        <>
          <h1 className={s.h1}>Your health information</h1>
          <div className={f.notice}>
            <p>
              <strong>Why we ask.</strong> NutriLens uses your health needs only to check products for you. They&apos;re encrypted,
              never shared with partners or used for advertising, and you can download or delete them at any time
              (Nigeria Data Protection Act 2023).
            </p>
          </div>
          <form method="post" action="/api/me/consent" className={f.form}>
            <input type="hidden" name="action" value="grant" />
            <label className={f.check}>
              <input type="checkbox" name="agree" value="yes" />
              <span className={f.checkText}>
                I agree to NutriLens storing my health and dietary information for this purpose.
                <span className={f.checkDesc}>Policy version {"2026-11-v1"}</span>
              </span>
            </label>
            <button className={s.btn} type="submit">
              Agree and continue
            </button>
          </form>
          <form method="post" action="/api/me/consent">
            <input type="hidden" name="action" value="skip" />
            <button className={s.btnSecondary} type="submit">
              Not now: show general ratings only
            </button>
          </form>
        </>
      )}

      {step === 3 && (
        <>
          <h1 className={s.h1}>Your health needs</h1>
          <p className={s.lead}>Select everything that applies. You can change this any time in your profile.</p>
          <NeedsEditor
            initial={await getMyNeeds(session)}
            asksAi={wordInterpreterProvider() !== "none"}
            finish={{ action: "/api/me/onboarding", label: "Finish" }}
          />
        </>
      )}

      <form method="post" action="/api/auth/sign-out" className={f.form}>
        <button className={s.btnSecondary} type="submit">
          Sign out
        </button>
      </form>
    </main>
  );
}
