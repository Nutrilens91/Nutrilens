import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AskChat } from "@/components/ask-chat";
import s from "@/components/ui.module.css";
import { askOn, MAX_QUESTION, parseQuestion, suggestedQuestions } from "@/server/ask";
import { myAiConsent } from "@/server/dal";
import { askContext, parseAskTarget } from "@/server/result-advice";
import { requireOnboarded } from "@/server/session";

export const metadata: Metadata = { title: "Ask about a product", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * "Ask about this product": follow-up questions about one result (a stored scan, ?scan=, or a
 * live one, ?product=), for the account holder or one of the people they shop for (?for=).
 * Answers come from /api/ask; this page only sets the scene. Without the "ai_advice" consent
 * there is nothing to ask with, so the person is sent to where they can turn it on.
 */
export default async function AskPage({ searchParams }: Props) {
  const session = await requireOnboarded();
  const sp = await searchParams;
  const target = parseAskTarget(sp);
  if (!target || !askOn()) notFound();
  if (!(await myAiConsent(session))) redirect("/profile#privacy");
  const ctx = await askContext(session, target);
  // Someone else's scan id gives the same 404 as one that doesn't exist.
  if (!ctx) notFound();
  return (
    <div className={s.pageNarrow}>
      <p className={s.kicker}>
        <Link href={ctx.back}>‹ Back to the result</Link>
      </p>
      <h1 className={s.h1}>Ask about {ctx.productName}</h1>
      <p className={s.lead}>
        Answers use this label, {ctx.who ? `${ctx.who}'s` : "your"} profile and food log. Nothing else.
      </p>
      <AskChat
        target={{ scan: target.scanId, product: target.productId, for: ctx.personId ?? undefined }}
        first={parseQuestion(typeof sp.q === "string" ? sp.q : undefined) ?? undefined}
        suggestions={suggestedQuestions({ kind: ctx.input.product.kind, who: ctx.who, others: ctx.input.others.map((o) => o.name) })}
        maxLength={MAX_QUESTION}
      />
    </div>
  );
}
