import type { Metadata } from "next";
import Link from "next/link";
import f from "@/components/forms.module.css";
import { PasswordField } from "@/components/password-field";
import { Notice } from "@/components/notice";
import s from "@/components/ui.module.css";
import { safeNext } from "@/server/validate";
import { AuthShell, type SearchParams } from "../auth-shell";
import w from "../welcome.module.css";

export const metadata: Metadata = { title: "Sign in", robots: { index: false } };

export default async function SignInPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  // Where to go after signing in (?next=, a same-origin path only; admin audit 2026-11-28, item 7).
  const next = safeNext(sp.next, "");
  return (
    <AuthShell title="Sign in">
      <Notice e={sp.e} m={sp.m} />
      <form method="post" action="/api/auth/sign-in" className={f.form}>
        {next && <input type="hidden" name="next" value={next} />}
        <label className={f.field}>
          Email
          <input className={f.input} type="email" name="email" autoComplete="email" required maxLength={254} />
        </label>
        <PasswordField label="Password" autoComplete="current-password" />
        <button className={s.btn} type="submit">
          Sign in
        </button>
      </form>
      <p className={f.links}>
        <Link href="/forgot-password">Forgot password?</Link>
        <Link href="/sign-up">Create an account</Link>
      </p>
      <p className={w.divider}>or</p>
      <Link className={s.btnSecondary} href="/sign-in/phone">
        Sign in with a phone code
      </Link>
    </AuthShell>
  );
}
