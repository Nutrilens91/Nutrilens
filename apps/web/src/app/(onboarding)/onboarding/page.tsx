import type { Metadata } from "next";
import { redirect } from "next/navigation";
import f from "@/components/forms.module.css";
import { AboutEditor } from "@/components/about-editor";
import { NeedsEditor } from "@/components/needs-editor";
import { Notice } from "@/components/notice";
import { SignOutConfirm } from "@/components/sign-out-confirm";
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
  const needs = await getMyNeeds(session);
  // Named, not numbered: people often arrive with the first steps already done, and "Step 3 of 3"
  // as the first screen read as broken (fix plan P4-05).
  const STEP_NAME = { 1: "Age check", 2: "Your consent", 3: "Your health needs" } as const;
  const STEP_SHORT = { 1: "Age", 2: "Consent", 3: "Health needs" } as const;

  return (
    <main id="main" className={s.pageNarrow}>
      <p className={s.kicker}>Setting up NutriLens · {STEP_NAME[step]}</p>
      {/* Where they are and what is left (tester feedback 2026-12-23: the app did not guide
          people). Steps already done are ticked, so arriving at the last one doesn't read as broken. */}
      <ol className={f.progress} aria-label="Setup steps">
        {([1, 2, 3] as const).map((n) => (
          <li key={n} className={n === step ? f.progressNow : n < step ? f.progressDone : f.progressTodo} aria-current={n === step ? "step" : undefined}>
            {n < step ? "✓ " : `${n}. `}
            {STEP_SHORT[n]}
            {n < step && <span className="visually-hidden"> (done)</span>}
          </li>
        ))}
      </ol>
      <Notice e={sp.e} />

      {step === 1 && (
        <>
          <h1 className={s.h1}>Before we start</h1>
          <p className={s.lead}>
            Three quick steps, about a minute: confirm your age, choose whether NutriLens may keep your health details, then tell it what
            to check for. After that you can scan your first product.
          </p>
          <form method="post" action="/api/me/age" className={f.form}>
            {/* Named by its visible text, not its value (UX audit 2026-11-28). */}
            <label className={f.check} htmlFor="adult">
              <input id="adult" type="checkbox" name="adult" value="yes" required aria-labelledby="adult-name" />
              <span className={f.checkText}>
                <span id="adult-name">I am 18 or older.</span>
              </span>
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
          <p className={s.lead}>
            Next you&apos;ll tell NutriLens your allergies and health conditions, so every product is checked for you. It needs your
            agreement to keep them.
          </p>
          <div className={f.notice}>
            <p>
              <strong>Why we ask.</strong> NutriLens uses your health needs only to check products for you. They&apos;re encrypted,
              never shared with partners or used for advertising, and you can download or delete them at any time
              (Nigeria Data Protection Act 2023).
            </p>
          </div>
          <form method="post" action="/api/me/consent" className={f.form}>
            <input type="hidden" name="action" value="grant" />
            <label className={f.check} htmlFor="agree">
              <input id="agree" type="checkbox" name="agree" value="yes" aria-labelledby="agree-name" aria-describedby="agree-desc" />
              <span className={f.checkText}>
                <span id="agree-name">I agree to NutriLens storing my health and dietary information for this purpose.</span>
                <span className={f.checkDesc} id="agree-desc">
                  Policy version {"2026-11-v1"}
                </span>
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
          <p className={s.lead}>
            Tick what applies to you and every product is checked against it. There are four short groups: health conditions, life
            stage, diet, then allergies. Skip any that don&apos;t apply. You can change this any time in your profile.
          </p>
          {/* Optional, and saved as it is filled in: age, size, goal and activity set the daily limits.
              Folded away here so the needs come first (the form was a screen long before them); it is
              open on the profile page. */}
          <details className={s.card}>
            <summary>Optional: your age, weight and goal, for daily limits that fit you</summary>
            <AboutEditor initial={needs.about ?? {}} />
          </details>
          <NeedsEditor
            initial={needs}
            asksAi={wordInterpreterProvider() !== "none"}
            finish={{ action: "/api/me/onboarding", label: "Finish" }}
            stepped
          />
        </>
      )}

      {/* Asks first, without needing JavaScript (UX audit 2026-11-28). */}
      <SignOutConfirm quiet />
    </main>
  );
}
