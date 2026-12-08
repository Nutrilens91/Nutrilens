import type { Metadata } from "next";
import Link from "next/link";
import f from "@/components/forms.module.css";
import { Notice } from "@/components/notice";
import { PasswordField } from "@/components/password-field";
import { RememberedEmail } from "@/components/remembered-email";
import { Turnstile } from "@/components/turnstile";
import s from "@/components/ui.module.css";
import { config } from "@/server/config";
import { AuthShell, type SearchParams } from "../auth-shell";
import w from "../welcome.module.css";

export const metadata: Metadata = { title: "Create an account", robots: { index: false } };

export default async function SignUpPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  // Closed beta (docs/beta-plan.md): the server refuses new accounts without a cohort code.
  const inviteOnly = (process.env.BETA_INVITE_CODES ?? "").trim() !== "";
  // Direct sign-up (config.simpleAuth, no email provider set up): password here, no email link.
  const direct = config.simpleAuth;
  return (
    <AuthShell
      title="Create your account"
      lead={
        direct
          ? "Enter your email and choose a password. You'll be signed in straight away."
          : "Enter your email and we'll send you a link to confirm it. You'll choose your password when you open the link."
      }
    >
      <Notice e={sp.e} />
      <form method="post" action="/api/auth/sign-up" className={f.form}>
        <label className={f.field}>
          Email
          {/* Kept after an error such as a weak password (UX audit 2026-11-28); never put in the URL. */}
          <RememberedEmail hasError={typeof sp.e === "string" && sp.e !== ""} />
        </label>
        {direct && <PasswordField label="Password" hint="At least 10 characters. A short phrase is easiest to remember." autoComplete="new-password" minLength={10} />}
        {inviteOnly && (
          <label className={f.field}>
            Invite code
            <span className={f.hint}>NutriLens is in a closed beta. Enter the code you were given.</span>
            <input className={f.input} type="text" name="invite" autoComplete="off" autoCapitalize="characters" spellCheck={false} required maxLength={64} />
          </label>
        )}
        {!direct && <Turnstile />}
        <button className={s.btn} type="submit">
          Create account
        </button>
      </form>
      <p className={w.divider}>or</p>
      <Link className={s.btnSecondary} href="/sign-in/phone">
        Use a phone number instead
      </Link>
      <p className={f.links}>
        Already have an account? <Link href="/sign-in">Sign in</Link>
      </p>
    </AuthShell>
  );
}
