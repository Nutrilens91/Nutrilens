import type { Metadata } from "next";
import f from "@/components/forms.module.css";
import { PasswordField } from "@/components/password-field";
import { Notice } from "@/components/notice";
import s from "@/components/ui.module.css";
import { AuthShell, type SearchParams } from "../auth-shell";

export const metadata: Metadata = { title: "Choose a new password", robots: { index: false }, referrer: "same-origin" };

export default async function ResetPasswordPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const token = typeof sp.token === "string" ? sp.token.slice(0, 400) : "";
  return (
    <AuthShell title="Choose a new password" lead="You'll be signed out on all other devices.">
      <Notice e={sp.e} />
      <form method="post" action="/api/auth/reset" className={f.form}>
        <input type="hidden" name="token" value={token} />
        <PasswordField label="New password" hint="At least 10 characters." autoComplete="new-password" minLength={10} />
        <button className={s.btn} type="submit">
          Save password
        </button>
      </form>
    </AuthShell>
  );
}
