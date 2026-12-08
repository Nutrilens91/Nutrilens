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
  // The number was refused as a Nigerian mobile: the field says so too (UX audit 2026-11-28).
  const badPhone = sp.e === "bad_phone" || sp.e === "invalid_input";
  return (
    <AuthShell title="Use your phone" lead="We'll text you a 6-digit code. New here? This also creates your account.">
      <Notice e={sp.e === "invalid_input" ? "bad_phone" : sp.e} />
      <form method="post" action="/api/auth/phone/request" className={f.form}>
        <label className={f.field}>
          Nigerian mobile number
          <span className={f.hint} id="phone-hint">
            11 digits, starting 07, 08 or 09. For example 0803 123 4567
          </span>
          <input
            className={f.input}
            type="tel"
            name="phone"
            autoComplete="tel"
            inputMode="tel"
            required
            maxLength={20}
            aria-describedby="phone-hint"
            aria-invalid={badPhone || undefined}
          />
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
