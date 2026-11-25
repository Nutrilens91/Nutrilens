import type { Metadata } from "next";
import Link from "next/link";
import f from "@/components/forms.module.css";
import { Notice } from "@/components/notice";
import { Turnstile } from "@/components/turnstile";
import s from "@/components/ui.module.css";
import { AuthShell, type SearchParams } from "../auth-shell";

export const metadata: Metadata = { title: "Reset your password", robots: { index: false } };

export default async function ForgotPasswordPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  return (
    <AuthShell title="Reset your password" lead="Enter your email and we'll send you a link to choose a new password.">
      <Notice e={sp.e} />
      <form method="post" action="/api/auth/forgot" className={f.form}>
        <label className={f.field}>
          Email
          <input className={f.input} type="email" name="email" autoComplete="email" required maxLength={254} />
        </label>
        <Turnstile />
        <button className={s.btn} type="submit">
          Send reset link
        </button>
      </form>
      <p className={f.links}>
        <Link href="/sign-in">Back to sign in</Link>
      </p>
    </AuthShell>
  );
}
