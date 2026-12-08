import type { Metadata } from "next";
import Link from "next/link";
import { CONDITION_GROUPS, DEFAULT_RULES, GENERAL_RULES, REVIEW } from "@nutrilens/rules";
import { SignedInFrame } from "@/components/signed-in-frame";
import s from "@/components/ui.module.css";
import { CONDITION_GROUP_TITLE, CONDITION_LABEL } from "@/lib/messages";
import { getActiveRules } from "@/server/rules-store";
import { RuleBlock } from "./rule-block";

export const metadata: Metadata = { title: "How NutriLens rates products" };

/**
 * The rules, in the open (fix plan P2-25, P3-19): the version, who reviewed it (or that the
 * review is still pending), the sources, and one page per condition. Public: no personal data.
 */
export default async function RulesPage() {
  const rules = await getActiveRules();
  return (
    <SignedInFrame>
      <h1 className={s.h1}>How NutriLens rates products</h1>
      <section className={s.card} aria-labelledby="version">
        <h2 id="version" className={s.cardTitle}>
          Rules version {rules.version}
          {rules.version !== DEFAULT_RULES.version ? ` (engine ${DEFAULT_RULES.version})` : ""}
        </h2>
        {REVIEW.status === "signed_off" && REVIEW.reviewer ? (
          <p className={s.lead}>
            Reviewed by {REVIEW.reviewer}
            {REVIEW.credentials ? `, ${REVIEW.credentials}` : ""}
            {REVIEW.date ? `, on ${REVIEW.date}` : ""}.
          </p>
        ) : (
          <p className={s.lead}>
            <strong>Dietitian review: pending.</strong> These rules are drafted from the sources listed on each page and haven&apos;t yet been
            signed off by a registered dietitian. Treat every result as product information, not medical advice.
          </p>
        )}
      </section>
      <RuleBlock title="For everyone" rule={GENERAL_RULES} />
      {(Object.keys(CONDITION_GROUPS) as (keyof typeof CONDITION_GROUPS)[]).map((g) => (
        <section key={g} className={s.card} aria-labelledby={`g-${g}`}>
          <h2 id={`g-${g}`} className={s.cardTitle}>
            {CONDITION_GROUP_TITLE[g]}
          </h2>
          <ul className={s.evidence}>
            {CONDITION_GROUPS[g].map((c) => (
              <li key={c}>
                <Link href={`/rules/${c}`}>{CONDITION_LABEL[c]?.label ?? c}</Link>: {CONDITION_LABEL[c]?.desc}
              </li>
            ))}
          </ul>
        </section>
      ))}
      <p className={s.note}>
        Results also depend on the data: &quot;Checked against pack&quot; products were compared with the physical pack by a reviewer;
        imported and community data can be wrong, and results say so. <Link href="/browse">Back to products</Link>
      </p>
    </SignedInFrame>
  );
}
