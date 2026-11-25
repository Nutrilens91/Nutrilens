import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CONDITIONS, REVIEW, RULE_SOURCES, type ConditionId } from "@nutrilens/rules";
import { PublicBar } from "@/components/public-bar";
import s from "@/components/ui.module.css";
import { CONDITION_LABEL } from "@/lib/messages";
import { getActiveRules } from "@/server/rules-store";
import { RuleBlock } from "../rule-block";

type Props = { params: Promise<{ id: string }> };

const known = (id: string): id is ConditionId => (CONDITIONS as readonly string[]).includes(id);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const id = (await params).id;
  return { title: known(id) ? `${CONDITION_LABEL[id]?.label ?? id}: what NutriLens checks` : "Not found" };
}

/** One condition: what is and isn't checked, thresholds and sources (fix plan P3-19). Public. */
export default async function ConditionRulesPage({ params }: Props) {
  const id = (await params).id;
  if (!known(id)) notFound();
  const rules = await getActiveRules();
  return (
    <main id="main" className={s.page}>
      <PublicBar />
      <p className={s.kicker}>
        <Link href="/rules">How NutriLens rates products</Link> · rules version {rules.version}
      </p>
      <h1 className={s.h1}>{CONDITION_LABEL[id]?.label ?? id}</h1>
      <RuleBlock title="The rules" rule={RULE_SOURCES[id]} />
      <p className={s.note}>
        {REVIEW.status === "signed_off" && REVIEW.reviewer
          ? `Reviewed by ${REVIEW.reviewer}${REVIEW.date ? ` on ${REVIEW.date}` : ""}.`
          : "Dietitian review: pending. Product information, not medical advice: your doctor or dietitian's advice comes first."}
      </p>
    </main>
  );
}
