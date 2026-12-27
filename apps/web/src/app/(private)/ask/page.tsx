import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AdviceSection } from "@/components/ai-advice";
import { AskChat } from "@/components/ask-chat";
import f from "@/components/forms.module.css";
import s from "@/components/ui.module.css";
import { askOn, MAX_PACK, MAX_QUESTION, parseQuestion, suggestedQuestions } from "@/server/ask";
import { myAiConsent } from "@/server/dal";
import { researchProduct } from "@/server/product-research";
import { askContext, parseAskTarget, unlistedGuide } from "@/server/result-advice";
import { requireOnboarded } from "@/server/session";

export const metadata: Metadata = { title: "Ask about a product", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * "Ask about this product": follow-up questions about one result (a stored scan, ?scan=, or a
 * live one, ?product=), for the account holder or one of the people they shop for (?for=).
 * Answers come from /api/ask; this page only sets the scene. Without the "ai_advice" consent
 * there is nothing to ask with, so the person is sent to where they can turn it on.
 *
 * ?unlisted=1 (2026-12-26): a pack NutriLens has no record of. The page opens with a guide to
 * what this person should avoid and read on a pack like it (?what= says what it is), and the
 * conversation starts from what the pack says. ?tell=1 opens the pack box on any result.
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
  const what = target.unlisted?.what ?? null;
  const guide = unlistedGuide(ctx, what ? researchProduct(session.userId, { name: what }) : undefined);
  const your = ctx.who ? `${ctx.who}'s` : "your";
  const unlistedHref = (personId: string | null) => {
    const q = new URLSearchParams({ unlisted: "1" });
    if (what) q.set("what", what);
    if (personId) q.set("for", personId);
    return `/ask?${q.toString()}`;
  };
  return (
    <div className={s.pageNarrow}>
      <p className={s.kicker}>
        <Link href={ctx.back}>{ctx.unlisted ? "‹ Back to scanning" : "‹ Back to the result"}</Link>
      </p>
      <h1 className={s.h1}>{ctx.unlisted ? (what ? `Ask about ${what}` : "Ask about a pack NutriLens doesn't have") : `Ask about ${ctx.productName}`}</h1>
      {ctx.unlisted ? (
        <>
          <p className={s.lead}>
            NutriLens has no record of this product, so nothing about it has been checked. Say what it is and type what the pack says: the answers
            use that, {your} profile and food log.
          </p>
          {ctx.people.length > 0 && (
            <p className={s.note}>
              For: {ctx.personId ? <Link href={unlistedHref(null)}>you</Link> : <strong>you</strong>}
              {ctx.people.map((p) => (
                <span key={p.id}> · {p.id === ctx.personId ? <strong>{p.name}</strong> : <Link href={unlistedHref(p.id)}>{p.name}</Link>}</span>
              ))}
            </p>
          )}
          <form method="get" action="/ask" className={f.field}>
            <input type="hidden" name="unlisted" value="1" />
            {ctx.personId && <input type="hidden" name="for" value={ctx.personId} />}
            <label htmlFor="ask-what">What is it?</label>
            <input id="ask-what" className={f.input} name="what" defaultValue={what ?? ""} maxLength={80} minLength={2} required placeholder="For example: instant noodles, malt drink, groundnut biscuits" autoComplete="off" />
            <button type="submit" className={s.btnSecondary}>
              {what ? "Change" : "Show what to check"}
            </button>
          </form>
          {guide && <AdviceSection advice={guide} who={ctx.who} mode="pack" />}
        </>
      ) : (
        <p className={s.lead}>
          Answers use this label, {your} profile and food log, and what you say the pack says. Nothing else.
        </p>
      )}
      <AskChat
        target={{ scan: target.scanId, product: target.productId, unlisted: ctx.unlisted || undefined, what: what ?? undefined, for: ctx.personId ?? undefined }}
        first={parseQuestion(typeof sp.q === "string" ? sp.q : undefined) ?? undefined}
        suggestions={suggestedQuestions({ kind: ctx.input.product.kind, who: ctx.who, others: ctx.input.others.map((o) => o.name), pack: !ctx.rated })}
        maxLength={MAX_QUESTION}
        maxPack={MAX_PACK}
        packOpen={ctx.unlisted || sp.tell === "1"}
        who={ctx.who}
      />
    </div>
  );
}
