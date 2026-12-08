import type { Metadata } from "next";
import { redirect } from "next/navigation";
import f from "@/components/forms.module.css";
import { Notice } from "@/components/notice";
import s from "@/components/ui.module.css";
import { mfaStatus } from "@/server/auth";
import { requireOnboarded } from "@/server/session";
import { safeNext } from "@/server/validate";

export const metadata: Metadata = { title: "Two-step verification", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Reviewers and admins must use an authenticator app (loophole S5). */
export default async function MfaPage({ searchParams }: Props) {
  const session = await requireOnboarded();
  const sp = await searchParams;
  // The staff page you were going to (?next=, same-origin paths only; admin audit 2026-11-28).
  const next = safeNext(sp.next, "/admin");
  if (session.role === "user") redirect("/home");
  if (session.mfaFresh) redirect(next);
  const status = await mfaStatus(session);

  return (
    <div className={s.pageNarrow}>
      <h1 className={s.h1}>Two-step verification</h1>
      <Notice e={sp.e} />
      {status.setup ? (
        <div className={s.card}>
          <p>Staff accounts need an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…).</p>
          <p>Add an account in the app with this setup key:</p>
          <p className={f.mono}>{status.setup.secret.replace(/(.{4})/g, "$1 ").trim()}</p>
          <details>
            <summary>Setup link (for apps that accept one)</summary>
            <p className={f.mono}>{status.setup.uri}</p>
          </details>
        </div>
      ) : (
        <p className={s.lead}>Enter the 6-digit code from your authenticator app.</p>
      )}
      <form method="post" action="/api/mfa/verify" className={f.form}>
        {next !== "/admin" && <input type="hidden" name="next" value={next} />}
        <label className={f.field}>
          Code
          <input className={f.input} name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required />
        </label>
        <button className={s.btn} type="submit">
          Verify
        </button>
      </form>
    </div>
  );
}
