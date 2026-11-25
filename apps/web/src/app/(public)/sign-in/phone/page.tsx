import type { Metadata } from "next";
import Link from "next/link";
import f from "@/components/forms.module.css";
import { Notice } from "@/components/notice";
import { Turnstile } from "@/components/turnstile";
import s from "@/components/ui.module.css";
import { AuthShell, type SearchParams } from "../../auth-shell";

export const metadata: Metadata = { title: "Sign in with your phone", robots: { index: false } };

export default async function PhoneSignInPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  return (
    <AuthShell title="Use your phone" lead="We'll text you a 6-digit code. New here? This also creates your account.">
      <Notice e={sp.e} />
      <form method="post" action="/api/auth/phone/request" className={f.form}>
        <label className={f.field}>
          Nigerian mobile number
          <span className={f.hint}>For example 0803 123 4567</span>
          <input className={f.input} type="tel" name="phone" autoComplete="tel" inputMode="tel" required maxLength={20} />
        </label>
        <Turnstile />
        <button className={s.btn} type="submit">
          Send code
        </button>
      </form>
      <p className={f.links}>
        <Link href="/sign-in">Use email instead</Link>
      </p>
    </AuthShell>
  );
}
