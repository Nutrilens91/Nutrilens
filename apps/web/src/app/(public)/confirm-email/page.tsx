import type { Metadata } from "next";
import f from "@/components/forms.module.css";
import { Notice } from "@/components/notice";
import s from "@/components/ui.module.css";
import { AuthShell, type SearchParams } from "../auth-shell";

export const metadata: Metadata = { title: "Confirm your email", robots: { index: false }, referrer: "same-origin" };

/**
 * The link from the welcome email, or from "Confirm my email" on the profile page, lands here.
 * The address is only confirmed when the person presses the button (a POST), so email security
 * scanners that pre-open links can't use up the token.
 */
export default async function ConfirmEmailPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const token = typeof sp.token === "string" ? sp.token.slice(0, 400) : "";
  return (
    <AuthShell title="Confirm your email" lead="One tap to confirm this is your email address.">
      <Notice e={sp.e} />
      <form method="post" action="/api/auth/confirm-email" className={f.form}>
        <input type="hidden" name="token" value={token} />
        <button className={s.btn} type="submit">
          Confirm my email
        </button>
      </form>
      <p className={s.note}>Once it&apos;s confirmed you can reset your password if you forget it, and get alerts by email.</p>
    </AuthShell>
  );
}
