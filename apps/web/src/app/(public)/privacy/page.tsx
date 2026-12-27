import type { Metadata } from "next";
import Link from "next/link";
import s from "@/components/ui.module.css";
import { isDraft } from "@/lib/legal";
import { LegalPage } from "../legal-page";

export const metadata: Metadata = {
  title: "Privacy policy",
  description: "What NutriLens collects, why, who processes it, how long it is kept, and your rights under the Nigeria Data Protection Act 2023.",
  robots: isDraft("privacy") ? { index: false } : undefined,
};

/**
 * DRAFT privacy policy, written from what the code actually stores (docs/compliance/dpia.md).
 * Counsel and the DPO must review it; every [placeholder] must be filled before it goes final.
 */
export default function PrivacyPage() {
  return (
    <LegalPage id="privacy">
      <section className={s.card}>
        <h2 className={s.cardTitle}>Who we are</h2>
        <p>
          NutriLens is operated by [Company legal name], [registered address], RC [number] (&ldquo;we&rdquo;). We are the data controller for
          the information described here. Our Data Protection Officer is [DPO name], reachable at [dpo email address].
        </p>
      </section>

      <section className={s.card}>
        <h2 className={s.cardTitle}>The short version</h2>
        <ul className={s.evidence}>
          <li>Your health needs are only stored if you tick the consent box, and they are encrypted.</li>
          <li>You can download everything, delete your health data, or delete your account at any time from your profile.</li>
          <li>We don&apos;t sell your data, and we don&apos;t use advertising or tracking cookies.</li>
          <li>Partner shops never receive your health information.</li>
          <li>NutriLens gives product information, not medical advice.</li>
        </ul>
      </section>

      <section className={s.card}>
        <h2 className={s.cardTitle}>What we collect and why</h2>
        <ul className={s.evidence}>
          <li>
            <strong>Account:</strong> your email address or Nigerian phone number, a scrambled (hashed) password if you use one, when you
            confirmed you are 18 or over, and the sessions you are signed in on (with the browser name). Purpose: running your account.
            Basis: contract.
          </li>
          <li>
            <strong>Health needs</strong> (conditions such as high blood pressure or diabetes, allergies, intolerances and words you want to
            avoid): sensitive personal data. Stored only with your explicit consent, encrypted, and used only to check products for you. We
            record which version of this policy you agreed to and when. Basis: explicit consent, which you can withdraw at any time;
            withdrawing deletes this data.
          </li>
          <li>
            <strong>Scans and results:</strong> which product you checked, when and how (camera, photo, typed barcode or search), and an
            encrypted copy of the result as it was shown, so your history shows what you saw. Basis: contract (and consent, where the result
            used your health needs).
          </li>
          <li>
            <strong>Recommendation activity</strong>, only if you tick &quot;Use my activity to improve recommendations&quot; on your
            profile (it is never ticked for you): which options a result showed you, in what order, and whether you opened, compared,
            saved or logged one, with the numbers used to order them. Those numbers include which conditions you declared, so they are
            stored encrypted. We use them to train and test how options are ordered. Before any of it is used for training, your account
            and scan ids are replaced with random ones, and combinations of conditions shared by fewer than five people are left out.
            Basis: explicit consent, separate from the consent for your health needs.
          </li>
          <li>
            <strong>Saved products and your food log</strong> (what you marked as eaten, the amount and time, and estimated sugar, salt and
            calories). Basis: contract.
          </li>
          <li>
            <strong>Products you send us:</strong> photos of the packaging, the barcode, and the details you checked. Photos are re-saved
            without location or camera information. Reviewers see them. Basis: legitimate interest in an accurate catalogue, and your request.
          </li>
          <li>
            <strong>Problem reports:</strong> what is wrong, your note and an optional photo. Basis: legitimate interest.
          </li>
          <li>
            <strong>Notifications:</strong> messages about your submissions and safety alerts about products you saved or ate, in the app and
            (unless you turn it off) by email. Basis: contract; safety alerts also vital interests.
          </li>
          <li>
            <strong>Security records:</strong> a log of account and staff actions (for example sign-ins, data exports, review decisions), linked
            to your account id but never containing your health data or password. Short-lived counters keyed by IP address, email or phone
            number limit abuse such as password guessing. Basis: legitimate interest in keeping accounts safe, and legal obligation.
          </li>
          <li>
            <strong>Usage counts:</strong> daily totals such as &ldquo;barcode scans today&rdquo;, with no user id, IP address, cookie or product
            attached. Partner link clicks are counted per offer per day, also without who clicked.
          </li>
        </ul>
      </section>

      <section className={s.card}>
        <h2 className={s.cardTitle}>Who else processes it</h2>
        <p>We use these service providers, under contracts that limit them to processing on our instructions:</p>
        <ul className={s.evidence}>
          <li>Hosting and database: [hosting provider] and [database provider], in [region/country].</li>
          <li>Photo storage: [Amazon S3 / Cloudflare R2], in [region].</li>
          <li>Email: Resend ([country]). Text messages for phone sign-in: Termii (Nigeria).</li>
          <li>Bot protection on sign-up and password reset: Cloudflare Turnstile, which checks your browser and connection.</li>
          <li>
            Reading label photos (if switched on): Anthropic ([country]) receives <strong>only the packaging photos</strong> you send, never
            your account or health information. Photos sent for a label check are deleted as soon as they have been read. [Confirm
            Anthropic&apos;s data-retention terms for API inputs.]
          </li>
          <li>
            Explaining a result (if switched on, and only when you press &ldquo;Explain this result&rdquo;): Anthropic receives the
            product&apos;s label facts and the result&apos;s verdict and reasons. The reasons can name a health need you declared (for example
            &ldquo;Your health profile says you have a peanut allergy&rdquo;). Your name, email, account and the rest of your profile are not sent.
          </li>
          <li>
            Reviewing your week (if switched on, and only when you press &ldquo;Review my week&rdquo; on your food log): Anthropic receives
            your daily targets, your totals and warnings for the week, and the names of the products you logged and of the lower options
            suggested. A target&apos;s reason can name a health need you declared (for example high blood pressure). Your name, email,
            account and the rest of your profile are not sent.
          </li>
          <li>
            Advice written for you by AI (if switched on, and only after you tick &ldquo;Write advice for me with AI&rdquo; in your
            profile): for each result, and when you ask a question about a product, Anthropic receives the product&apos;s label facts
            with your health needs, age, sex, height, weight, goal and activity, your daily limits, and the names and amounts of what
            you logged in the past week. For someone you shop for, their first name and their needs are sent instead of yours. Your
            name, email, phone number and account are never sent, and nothing is sent until you tick that box. You can turn it off in
            your profile at any time; the ratings, limits and allergy checks are worked out by fixed rules and stay.
          </li>
          <li>
            Looking a product up on the web (if switched on): when you open a product or ask for a rating by name, Anthropic receives the
            product&apos;s <strong>name, brand, barcode, size and kind</strong> and searches the web for it. Never your account, your health
            needs or that it was you who asked: what is found is checked against your allergies on our own servers. What is found is kept for
            30 days and shown to everyone who opens that product.
          </li>
          <li>
            Open Food Facts: when a barcode isn&apos;t in our catalogue we ask their public database for it. Only the barcode number is
            sent, never anything about you.
          </li>
        </ul>
        <p>
          Some providers are outside Nigeria. Where personal data leaves Nigeria we rely on [adequacy decision / standard contractual clauses /
          other safeguard under the NDPA 2023 and NDPC guidance]. [List countries.]
        </p>
      </section>

      <section className={s.card}>
        <h2 className={s.cardTitle}>How long we keep it</h2>
        <ul className={s.evidence}>
          <li>Account, scans, saved products and log: until you delete them or your account.</li>
          <li>
            Health needs: until you delete them, withdraw consent, or delete your account. At that moment your saved results are changed
            to general ratings, and safety alerts based on your needs are deleted, so nothing worked out from your health needs is kept.
          </li>
          <li>
            Recommendation activity: until you untick the box, withdraw consent for your health needs, delete your health data or delete
            your account. It is deleted at that moment.
          </li>
          <li>Photos of rejected, withdrawn or duplicate submissions, and of closed problem reports: 30 days after the decision.</li>
          <li>Security and audit records: [N years], because they are needed to investigate abuse and prove what happened.</li>
          <li>
            Backups: deleted data can survive in encrypted database backups for up to [30] days, after which the backups are overwritten. We
            don&apos;t restore deleted accounts from backups except to recover from a disaster, and then we re-apply deletions from our deletion
            register.
          </li>
        </ul>
      </section>

      <section className={s.card}>
        <h2 className={s.cardTitle}>Your rights</h2>
        <ul className={s.evidence}>
          <li>
            <strong>See and take your data:</strong> &ldquo;Download my data&rdquo; on your profile gives a JSON file and CSV files.
          </li>
          <li>
            <strong>Correct it:</strong> edit your health needs and settings at any time.
          </li>
          <li>
            <strong>Delete it:</strong> &ldquo;Delete my health data&rdquo; or &ldquo;Delete my account&rdquo; on your profile. Deletion is immediate
            in the app, including your photo files.
          </li>
          <li>
            <strong>Withdraw consent</strong> to health data at any time; you then see general ratings only. You can also stop sharing
            your recommendation activity at any time on your profile, on its own.
          </li>
          <li>
            <strong>Object or restrict</strong> processing, or ask a question: write to [dpo email address]. We answer within [30] days.
          </li>
          <li>
            <strong>Complain</strong> to the Nigeria Data Protection Commission ([NDPC contact details]).
          </li>
        </ul>
      </section>

      <section className={s.card}>
        <h2 className={s.cardTitle}>Cookies and storage on your device</h2>
        <p>
          One cookie keeps you signed in, and a second, short-lived one remembers your phone number for 10 minutes while you enter a sign-in
          code. Neither is used for advertising or tracking. As a guest, your recent products are kept in your browser only. Food log
          entries made offline wait in your browser until you are back online.
        </p>
      </section>

      <section className={s.card}>
        <h2 className={s.cardTitle}>Children</h2>
        <p>NutriLens is for people aged 18 and over. We ask you to confirm your age when you create an account.</p>
      </section>

      <section className={s.card}>
        <h2 className={s.cardTitle}>Security and breaches</h2>
        <p>
          Health data, result copies and staff sign-in secrets are encrypted. Staff who review products can&apos;t see anyone&apos;s health
          needs. If a breach puts your rights at risk, we will tell the NDPC within 72 hours and tell you without undue delay, as the NDPA
          requires.
        </p>
      </section>

      <p className={s.note}>
        See also: <Link href="/help/allergies">Using NutriLens with a severe allergy</Link>.
      </p>
    </LegalPage>
  );
}
