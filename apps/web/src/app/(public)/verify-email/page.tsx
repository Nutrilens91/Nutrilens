import type { Metadata } from "next";
import f from "@/components/forms.module.css";
import { Notice } from "@/components/notice";
import { PasswordField } from "@/components/password-field";
import s from "@/components/ui.module.css";
import { AuthShell, type SearchParams } from "../auth-shell";

export const metadata: Metadata = { title: "Confirm your email", robots: { index: false }, referrer: "same-origin" };

/**
 * The emailed link lands here, and the account is only created when the person presses the
 * button (a POST). Email security scanners that pre-open links can't use up the token.
 * The password is chosen here, not at sign-up: only someone who can open the link sets it
 * (finding S-01).
 */
export default async function VerifyEmailPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const token = typeof sp.token === "string" ? sp.token.slice(0, 400) : "";
  return (
    <AuthShell title="Confirm your email" lead="Choose a password to finish creating your NutriLens account.">
      <Notice e={sp.e} />
      <form method="post" action="/api/auth/verify-email" className={f.form}>
        <input type="hidden" name="token" value={token} />
        <PasswordField label="Password" hint="At least 10 characters. A short phrase is easiest to remember." autoComplete="new-password" minLength={10} />
        <button className={s.btn} type="submit">
          Confirm and continue
        </button>
      </form>
    </AuthShell>
  );
}
