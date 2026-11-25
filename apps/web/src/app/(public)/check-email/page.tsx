import type { Metadata } from "next";
import Link from "next/link";
import s from "@/components/ui.module.css";
import { AuthShell, type SearchParams } from "../auth-shell";

export const metadata: Metadata = { title: "Check your email", robots: { index: false } };

/** The same message whether or not the address has an account (loophole W11). */
export default async function CheckEmailPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const reset = sp.for === "reset";
  return (
    <AuthShell
      title="Check your email"
      lead={
        reset
          ? "If that address has a NutriLens account, we've sent a link to reset your password. It works for 1 hour."
          : "We've sent a message to that address. Open the link in it to finish. The link works for 24 hours."
      }
    >
      <p className={s.note}>Nothing arrived after a few minutes? Check your spam folder, then try again.</p>
      <Link className={s.btnSecondary} href="/sign-in">
        Back to sign in
      </Link>
    </AuthShell>
  );
}
