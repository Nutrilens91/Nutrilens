import type { Metadata } from "next";
import Link from "next/link";
import f from "@/components/forms.module.css";
import { NeedsEditor } from "@/components/needs-editor";
import { Notice } from "@/components/notice";
import s from "@/components/ui.module.css";
import { getMe, getMyNeeds } from "@/server/dal";
import { getNotifyEmail } from "@/server/notifications";
import { requireOnboarded } from "@/server/session";
import { wordInterpreterProvider } from "@/server/word-interpreter";

export const metadata: Metadata = { title: "Profile" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function ProfilePage({ searchParams }: Props) {
  const session = await requireOnboarded();
  const me = await getMe(session);
  if (!me) return null;
  const sp = await searchParams;
  const needs = me.consent.active ? await getMyNeeds(session) : null;
  const notifyEmail = await getNotifyEmail(session);

  return (
    <div className={s.page}>
      <div className={s.pageHead}>
        <div className={s.pageHeadText}>
          <h1 className={s.h1}>Profile</h1>
          <p className={s.lead}>Your health needs, notifications, data and sign-in settings.</p>
        </div>
      </div>
      <Notice e={sp.e} m={sp.m} />

      <div className={s.split}>
      <div className={s.splitMain}>
      <section className={s.card} aria-labelledby="needs">
        <h2 id="needs" className={s.cardTitle}>
          Your health needs
        </h2>
        {needs ? (
          <NeedsEditor initial={needs} asksAi={wordInterpreterProvider() !== "none"} />
        ) : (
          <form method="post" action="/api/me/consent" className={f.form}>
            <p className={s.lead}>
              You&apos;re seeing general ratings. To personalise them, agree to NutriLens storing your health information (encrypted,
              never shared or used for ads).
            </p>
            <input type="hidden" name="action" value="grant" />
            <label className={f.check}>
              <input type="checkbox" name="agree" value="yes" />
              <span className={f.checkText}>I agree to NutriLens storing my health and dietary information to assess products for me.</span>
            </label>
            <button className={s.btn} type="submit">
              Agree and add health needs
            </button>
          </form>
        )}
      </section>
      </div>

      <div className={s.splitAside}>
      <section className={s.card} aria-labelledby="account">
        <h2 id="account" className={s.cardTitle}>
          Account
        </h2>
        <p>{me.email ?? me.phone}</p>
        {(me.role === "admin" || me.role === "reviewer") && (
          <Link className={s.btnSecondary} href="/admin">
            Reviewer dashboard
          </Link>
        )}
      </section>

      <section className={s.card} aria-labelledby="notifications-title" id="notifications">
        <h2 className={s.cardTitle} id="notifications-title">
          Notifications
        </h2>
        <p className={s.note}>
          We tell you in <Link href="/notifications">Notifications</Link> when a reviewer decides on something you sent, or when a product you
          saved or ate gets a new result. Emails never mention your health needs.
        </p>
        {me.email ? (
          <form method="post" action="/api/me/notifications/email" className={f.form}>
            <p>{notifyEmail ? "Email copies are on." : "Email copies are off."}</p>
            <input type="hidden" name="email" value={notifyEmail ? "off" : "on"} />
            <button className={s.btnSecondary} type="submit">
              {notifyEmail ? "Turn email copies off" : "Turn email copies on"}
            </button>
          </form>
        ) : (
          <p className={s.note}>Email copies need an account with an email address. You&apos;ll still see everything in Notifications.</p>
        )}
      </section>

      <section className={s.card} aria-labelledby="privacy">
        <h2 id="privacy" className={s.cardTitle}>
          Your data
        </h2>
        {me.consent.active && me.consent.grantedAt && (
          <p className={s.note}>
            Consent given {me.consent.grantedAt.toLocaleDateString("en-NG", { dateStyle: "medium" })} (policy {me.consent.policyVersion}).
          </p>
        )}
        <div className={f.row}>
          <a className={s.btnSecondary} href="/api/me/export" download>
            Download my data (JSON)
          </a>
          <a className={s.btnSecondary} href="/api/me/export?format=csv" download>
            Scan history (CSV)
          </a>
        </div>
        {me.consent.active && (
          <>
            <form method="post" action="/api/me/health">
              <button className={f.danger} type="submit">
                Delete my health data
              </button>
            </form>
            <form method="post" action="/api/me/consent">
              <input type="hidden" name="action" value="withdraw" />
              <button className={f.danger} type="submit">
                Withdraw consent (also deletes health data)
              </button>
            </form>
          </>
        )}
      </section>

      <section className={s.card} aria-labelledby="security">
        <h2 id="security" className={s.cardTitle}>
          Sign-in and security
        </h2>
        <div className={f.row}>
          <form method="post" action="/api/auth/sign-out">
            <button className={s.btnSecondary} type="submit">
              Sign out
            </button>
          </form>
          <form method="post" action="/api/auth/sign-out-all">
            <button className={s.btnSecondary} type="submit">
              Sign out of all devices
            </button>
          </form>
        </div>
      </section>

      <section className={s.card} aria-labelledby="delete">
        <h2 id="delete" className={s.cardTitle}>
          Delete account
        </h2>
        <p className={s.note}>This permanently deletes your account, health data and history. It can&apos;t be undone.</p>
        <form method="post" action="/api/me/delete" className={f.form}>
          <label className={f.field}>
            Type DELETE to confirm
            <input className={f.input} name="confirm" autoComplete="off" required pattern="DELETE" />
          </label>
          <button className={f.danger} type="submit">
            Delete my account
          </button>
        </form>
      </section>
      </div>
      </div>
    </div>
  );
}
