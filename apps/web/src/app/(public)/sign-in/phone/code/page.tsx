import type { Metadata } from "next";
import Link from "next/link";
import f from "@/components/forms.module.css";
import { Notice } from "@/components/notice";
import s from "@/components/ui.module.css";
import { AuthShell, type SearchParams } from "../../../auth-shell";

export const metadata: Metadata = { title: "Enter your code", robots: { index: false } };

export default async function PhoneCodePage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  return (
    <AuthShell title="Enter your code" lead="If that number can receive texts, a 6-digit code is on its way. It works for 10 minutes.">
      <Notice e={sp.e} />
      <form method="post" action="/api/auth/phone/verify" className={f.form}>
        <label className={f.field}>
          Code
          <input
            className={f.input}
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            required
          />
        </label>
        <button className={s.btn} type="submit">
          Continue
        </button>
      </form>
      <p className={f.links}>
        <Link href="/sign-in/phone">Send a new code</Link>
      </p>
    </AuthShell>
  );
}
