import type { Metadata } from "next";
import Link from "next/link";
import f from "@/components/forms.module.css";
import { NeedsEditor } from "@/components/needs-editor";
import { needsChips } from "@/lib/needs-view";
import { Notice } from "@/components/notice";
import { PasswordField } from "@/components/password-field";
import { SignOutConfirm } from "@/components/sign-out-confirm";
import s from "@/components/ui.module.css";
import { AboutEditor } from "@/components/about-editor";
import { DailyLimits } from "@/components/daily-limits";
import { adviserOn } from "@/server/ai-advice";
import { accountSecurity, getMe, getMyNeeds, getMyPeople, MAX_PEOPLE } from "@/server/dal";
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
  const people = needs ? await getMyPeople(session) : [];
  const notifyEmail = await getNotifyEmail(session);
  const security = await accountSecurity(session);
  // Messages from the sign-in settings are shown in that section, where the page scrolls to.
  const inSecurity = sp.in === "security";
  const phoneStep = sp.phone === "code";
  const chips = needs ? needsChips(needs) : [];

  return (
    <div className={s.page}>
      <div className={s.pageHead}>
        <div className={s.pageHeadText}>
          <h1 className={s.h1}>Profile</h1>
          <p className={s.lead}>
            The more NutriLens knows, the more personal every answer. Each part is optional, encrypted, and yours to delete.
          </p>
        </div>
      </div>
      {!inSecurity && <Notice e={sp.e} m={sp.m} />}
      {/* The page is long: what is saved, then a way to each part without scrolling past the rest
          (tester feedback 2026-12-23: features were hard to find). */}
      {needs && (
        <section className={s.card} aria-labelledby="checked-for">
          <h2 id="checked-for" className={s.cardTitle}>
            Every product is checked against
          </h2>
          {chips.length > 0 ? (
            <ul className={s.needChips} aria-label="Saved health needs">
              {chips.map((c) => (
                <li key={c} className={s.needChip}>
                  {c}
                </li>
              ))}
            </ul>
          ) : (
            <p className={s.note}>Nothing yet. Tick your allergies and conditions under &ldquo;Your health needs&rdquo; below.</p>
          )}
        </section>
      )}
      <nav aria-label="On this page">
        <ul className={s.jump}>
          {needs && (
            <li>
              <a href="#about">About you</a>
            </li>
          )}
          <li>
            <a href="#needs">Health needs</a>
          </li>
          {needs && (
            <>
              <li>
                <a href="#people">People I shop for</a>
              </li>
              <li>
                <a href="#limits">Daily limits</a>
              </li>
            </>
          )}
          <li>
            <a href="#notifications">Notifications</a>
          </li>
          <li>
            <a href="#privacy">My data and AI</a>
          </li>
          <li>
            <a href="#security">Password and sign-in</a>
          </li>
          <li>
            <a href="#sign-out">Sign out</a>
          </li>
        </ul>
      </nav>

      <div className={s.split}>
      <div className={s.splitMain}>
      {needs && (
        <section className={s.card} aria-labelledby="about">
          <h2 id="about" className={s.cardTitle}>
            About you
          </h2>
          <AboutEditor initial={needs.about ?? {}} />
        </section>
      )}
      <section className={s.card} aria-labelledby="needs">
        <h2 id="needs" className={s.cardTitle}>
          Your health needs
        </h2>
        {needs ? (
          // One group at a time, as in onboarding: the whole list was several screens long.
          <NeedsEditor initial={needs} asksAi={wordInterpreterProvider() !== "none"} stepped />
        ) : (
          <form method="post" action="/api/me/consent" className={f.form}>
            <p className={s.lead}>
              You&apos;re seeing general ratings. To personalise them, agree to NutriLens storing your health information (encrypted,
              never shared or used for ads).
            </p>
            <input type="hidden" name="action" value="grant" />
            {/* Named by its visible text, not its value (UX audit 2026-11-28). */}
            <label className={f.check} htmlFor="agree">
              <input id="agree" type="checkbox" name="agree" value="yes" aria-labelledby="agree-name" />
              <span className={f.checkText} id="agree-name">
                I agree to NutriLens storing my health and dietary information to assess products for me.
              </span>
            </label>
            <button className={s.btn} type="submit">
              Agree and add health needs
            </button>
          </form>
        )}
      </section>

      {needs && (
        <section className={s.card} aria-labelledby="people-title" id="people">
          <h2 id="people-title" className={s.cardTitle}>
            Who do you shop for?
          </h2>
          <p className={s.note}>Each person gets their own limits and allergy checks. On a result you choose who it is for.</p>
          <ul className={s.plainList}>
            <li className={s.listItem}>
              <span>
                <strong>Me</strong>
              </span>
            </li>
            {people.map((p) => (
              <li key={p.id} className={s.listItem}>
                <Link href={`/profile/people/${p.id}`}>
                  <strong>{p.name}</strong>
                  {typeof p.needs.about?.age === "number" ? `, ${p.needs.about.age}` : ""}
                </Link>
                <span className={s.note}>
                  {p.needs.conditions.length + p.needs.sensitivities.length + (p.needs.customAvoid?.length ?? 0) > 0 ? "Health needs added" : "No health needs yet"}
                </span>
              </li>
            ))}
          </ul>
          {people.length < MAX_PEOPLE ? (
            <form method="post" action="/api/me/people" className={f.form} aria-labelledby="add-person">
              <h3 id="add-person" className={f.legend}>
                Add a person
              </h3>
              <input type="hidden" name="action" value="add" />
              <div className={f.pair}>
                <label className={f.field}>
                  First name
                  <input className={f.input} name="name" maxLength={30} required autoComplete="off" />
                </label>
                <label className={f.field}>
                  Age
                  <input className={f.input} name="age" type="number" inputMode="numeric" min={1} max={110} step={1} />
                </label>
              </div>
              <button className={s.btnSecondary} type="submit">
                Add a person
              </button>
            </form>
          ) : (
            <p className={s.note}>You can add up to {MAX_PEOPLE} people.</p>
          )}
        </section>
      )}

      {needs && <DailyLimits needs={needs} />}
      {needs && (
        <Link className={s.btn} href="/scan">
          Scan a product
        </Link>
      )}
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

      <section className={s.card} aria-labelledby="privacy" id="privacy">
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
        {/* A second, separate opt-in (docs/recommender.md): never pre-ticked, never part of the health consent. */}
        {me.recConsent ? (
          <form method="post" action="/api/me/consent" className={f.form}>
            <p className={s.note}>
              <strong>Your activity is used to improve recommendations.</strong> NutriLens notes which options you are shown and which you
              open, compare, save or log. It is stored with your account, encrypted, and never shared or used for ads.
            </p>
            <input type="hidden" name="action" value="rec_withdraw" />
            <button className={s.btnSecondary} type="submit">
              Stop, and delete that record
            </button>
          </form>
        ) : (
          <form method="post" action="/api/me/consent" className={f.form}>
            <input type="hidden" name="action" value="rec_grant" />
            <label className={f.check} htmlFor="agree-rec">
              <input id="agree-rec" type="checkbox" name="agreeRec" value="yes" aria-labelledby="agree-rec-name" />
              <span className={f.checkText} id="agree-rec-name">
                Use my activity to improve recommendations.
              </span>
            </label>
            <p className={s.note}>
              Optional. NutriLens would note which options you are shown and which you open, compare, save or log, to learn which
              suggestions are useful. Allergies and avoid-words are never part of it. You can stop at any time, which deletes the
              record. <Link href="/privacy">Privacy policy</Link>
            </p>
            <button className={s.btnSecondary} type="submit">
              Save
            </button>
          </form>
        )}
        {/* A third, separate opt-in: what is sent to the AI provider is said next to the tick. */}
        {me.aiConsent ? (
          <form method="post" action="/api/me/consent" className={f.form}>
            <p className={s.note}>
              <strong>Advice written by AI is on.</strong> For each result, and when you ask a question, your health needs, age, size, goal,
              daily limits and what you logged are sent to our AI provider with the product&apos;s label. Never your name, email or account.
            </p>
            <input type="hidden" name="action" value="ai_withdraw" />
            <button className={s.btnSecondary} type="submit">
              Turn AI advice off
            </button>
          </form>
        ) : !adviserOn() ? null : (
          // Offered only while the adviser is switched on: nobody is asked to agree to something that
          // would not happen. Someone who already agreed keeps the block above, so they can turn it off.
          <form method="post" action="/api/me/consent" className={f.form}>
            <input type="hidden" name="action" value="ai_grant" />
            <label className={f.check} htmlFor="agree-ai">
              <input id="agree-ai" type="checkbox" name="agreeAi" value="yes" aria-labelledby="agree-ai-name" />
              <span className={f.checkText} id="agree-ai-name">
                Write advice for me with AI.
              </span>
            </label>
            <p className={s.note}>
              Optional. For each result, and when you ask a question, NutriLens would send your health needs, age, size, goal, daily limits
              and what you logged to our AI provider with the product&apos;s label, to write advice for you (and for the people you shop for,
              by first name). Never your name, email or account. Without it you still get every limit, check and rating: those are
              worked out by fixed rules, not AI. <Link href="/privacy">Privacy policy</Link>
            </p>
            <button className={s.btnSecondary} type="submit">
              Save
            </button>
          </form>
        )}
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

      <section className={s.card} aria-labelledby="security-title" id="security">
        <h2 id="security-title" className={s.cardTitle}>
          Sign-in and security
        </h2>
        {inSecurity && <Notice e={sp.e} m={sp.m} />}

        {security.email &&
          (security.emailConfirmed ? (
            <p>
              Email: <strong>{security.email}</strong> (confirmed).
            </p>
          ) : (
            <form method="post" action="/api/me/email-confirm" className={f.form} aria-labelledby="email-confirm-title">
              <h3 id="email-confirm-title" className={f.legend}>
                Confirm your email
              </h3>
              <p>
                <strong>{security.email}</strong> isn&apos;t confirmed yet. Until it is, we can&apos;t send you a password reset link or alerts by email.
              </p>
              <button className={s.btnSecondary} type="submit">
                Email me a confirm link
              </button>
            </form>
          ))}

        {security.hasPassword && (
          <form method="post" action="/api/me/password" className={f.form} aria-labelledby="password-title">
            <h3 id="password-title" className={f.legend}>
              Change password
            </h3>
            <PasswordField label="Current password" name="current" autoComplete="current-password" />
            <PasswordField label="New password" hint="At least 10 characters. A short phrase is easiest to remember." autoComplete="new-password" minLength={10} />
            <p className={s.note}>You stay signed in here; other devices are signed out.</p>
            <button className={s.btnSecondary} type="submit">
              Change password
            </button>
          </form>
        )}

        {security.phone ? (
          <p>
            Phone number: <strong>{security.phone}</strong>. You can sign in with a code texted to it.
          </p>
        ) : phoneStep ? (
          <form method="post" action="/api/me/phone" className={f.form} aria-labelledby="phone-title">
            <h3 id="phone-title" className={f.legend}>
              Add a phone number
            </h3>
            <input type="hidden" name="action" value="verify" />
            <label className={f.field}>
              Code from the text message
              <span className={f.hint}>6 digits. It works for 10 minutes.</span>
              <input className={f.input} name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required />
            </label>
            <div className={f.row}>
              <button className={s.btnSecondary} type="submit">
                Confirm number
              </button>
              <Link className={s.btnSecondary} href="/profile#security">
                Use a different number
              </Link>
            </div>
          </form>
        ) : (
          <form method="post" action="/api/me/phone" className={f.form} aria-labelledby="phone-title">
            <h3 id="phone-title" className={f.legend}>
              Add a phone number
            </h3>
            <input type="hidden" name="action" value="request" />
            <label className={f.field}>
              Nigerian mobile number
              <span className={f.hint}>We&apos;ll text a 6-digit code to check it&apos;s yours. For example 0803 123 4567</span>
              <input className={f.input} type="tel" name="phone" autoComplete="tel" inputMode="tel" required maxLength={20} />
            </label>
            <button className={s.btnSecondary} type="submit">
              Send code
            </button>
          </form>
        )}

        {/* Sign out lives here, away from Notifications, behind a confirmation (UX audit 2026-11-28). */}
        <h3 className={f.legend}>Sign out</h3>
        <div id="sign-out" className={s.stack}>
          <SignOutConfirm />
          <SignOutConfirm everywhere />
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
