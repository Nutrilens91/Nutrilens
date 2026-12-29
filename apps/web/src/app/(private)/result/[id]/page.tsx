import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AdviceSection } from "@/components/ai-advice";
import { AskFloat, AskOpener } from "@/components/ask-float";
import { ExplainSection } from "@/components/ai-explanation";
import { optionCount } from "@/components/better-options";
import { SENSITIVITY_NAMES } from "@nutrilens/rules";
import { PersonSwitch } from "@/components/person-switch";
import { ResultView } from "@/components/result-view";
import { ProductEstimate, WebAlert, WebRow } from "@/components/estimate";
import { needsEstimate } from "@/lib/estimate";
import { typicalFor } from "@/server/estimates";
import { researchOn, researchProduct, targetOf } from "@/server/product-research";
import { SaveButton } from "@/components/save-button";
import s from "@/components/ui.module.css";
import { getProductById, isSaved, liveResult, needsOf, recordOptionEvent } from "@/server/dal";
import { logsFromLastHours } from "@/server/food-tracking";
import { dayContext } from "@/server/personal-context";
import { askOn, MAX_PACK, MAX_QUESTION, suggestedQuestions } from "@/server/ask";
import { resultAdvice } from "@/server/result-advice";
import { explainInput } from "@/server/explain";
import { getActiveRules } from "@/server/rules-store";
import { requireOnboarded } from "@/server/session";
import { StaffProductLinks } from "@/components/staff-links";

export const metadata: Metadata = { title: "Result", robots: { index: false } };

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * A LIVE personal result (e.g. "See your match" from a public page, or an alternative).
 * Viewing it does not add to history; scanning, searching and re-checking do. Never cached (W1).
 * Logging what you ate needs a stored result (B2): "Log what I ate" keeps this result in History
 * and opens it there with the log panel open (owner feedback 2026-12-05: the log was hard to find).
 */
export default async function ResultPage({ params, searchParams }: Props) {
  const session = await requireOnboarded();
  const id = (await params).id;
  const sp = await searchParams;
  const explain = sp.explain === "1";
  const found = await getProductById(id);
  if (!found) notFound();
  if ("redirect" in found) redirect(`/result/${found.redirect}`);
  // Opened from an option of a stored result (?imp=): recorded only for someone who opted in to
  // recommendation events, and only when that impression is their own (docs/recommender.md).
  if (typeof sp.imp === "string") recordOptionEvent(session, "tapped", found.product.id, sp.imp);
  // "Who is this for?": the account holder, or one of the people they shop for (?for=).
  const who = await needsOf(session, typeof sp.for === "string" ? sp.for : null);
  const [snap, saved, rules, recent] = await Promise.all([
    liveResult(session, found.product.id, who.needs),
    isSaved(session, found.product.id),
    getActiveRules(),
    // The past week's entries: today's (Nigerian time) for "For you, today", the rest for the adviser.
    logsFromLastHours(session, 8 * 24, who.personId),
  ]);
  if (!snap) notFound();
  const self = `/result/${snap.product.id}`;
  const forQuery = who.personId ? `for=${who.personId}` : "";
  const ctx = dayContext(snap.product, who.needs, recent, { who: who.who, personId: who.personId });
  // What the web says about the product, never about the person (product-research.ts).
  const research = researchOn() ? researchProduct(session.userId, targetOf(snap.product)) : undefined;
  const estimated = needsEstimate(snap.assessment);
  const typical = estimated ? await typicalFor(snap.product) : null;
  const advice = await resultAdvice(session, { snap, ctx, needs: who.needs, who: who.who, recent, research });
  // No day verdict from the rules: the advice is a guide to the pack, and Ask starts from what the pack says.
  const packMode = advice.state === "on" && advice.mode === "pack";
  const tellHref = `/ask?product=${encodeURIComponent(snap.product.id)}${forQuery ? `&${forQuery}` : ""}&tell=1`;

  // With better options on offer, those are the main step; keeping this result is the second.
  const hasBetter = optionCount(snap) > 0;
  const drink = snap.product.kind === "drink";
  const notSuitable = snap.assessment.status === "not_suitable";
  return (
    <div className={s.page}>
      <ResultView
        snap={snap}
        live
        estimate={
          estimated
            ? (footer) => <ProductEstimate product={snap.product} base={snap.assessment} typical={typical} research={research ?? null} needs={who.needs} rules={rules} who={who.who} footer={footer} />
            : undefined
        }
        // Too thin to rate: what the pack says is the way to a real check.
        tell={
          estimated && (advice.ask || !askOn()) ? (
            <AskOpener className={s.btn} href={tellHref}>
              Type what the pack says
            </AskOpener>
          ) : undefined
        }
        webAlert={!estimated && research ? <WebAlert product={snap.product} base={snap.assessment} research={research} needs={who.needs} rules={rules} who={who.who} /> : undefined}
        webRow={!estimated && research ? <WebRow research={research} /> : undefined}
        rules={rules}
        day={ctx ? { ctx } : null}
        why={advice.state === "on" ? advice.advice : undefined}
        checkedFor={[...who.needs.sensitivities.map((x) => SENSITIVITY_NAMES[x] ?? x), ...(who.needs.customAvoid ?? [])]}
        who={who.who}
        forPerson={<PersonSwitch base={self} people={who.people} current={who.personId} />}
        advice={
          advice.state === "on" ? (
            <AdviceSection advice={advice.advice} who={who.who} mode={advice.mode} tellHref={packMode && !estimated ? tellHref : undefined} brief />
          ) : undefined
        }
        // Advice written for them replaces the on-request explanation.
        explain={advice.state === "on" ? undefined : <ExplainSection input={explainInput(snap.product, snap.assessment, snap.generalScore)} requested={explain} href={`${self}?explain=1${forQuery ? `&${forQuery}` : ""}#explain`} row />}
        save={<SaveButton productId={snap.product.id} saved={saved} next={`/result/${snap.product.id}`} />}
        // Keeps the result in History and opens its log panel (B2).
        nextStep={
          <form method="post" action="/api/scans" className={s.listForm}>
            <input type="hidden" name="productId" value={snap.product.id} />
            <input type="hidden" name="method" value="search" />
            <input type="hidden" name="then" value="log" />
            {who.personId && <input type="hidden" name="for" value={who.personId} />}
            <button type="submit" className={hasBetter || notSuitable ? s.btnSecondary : s.btn} title="Adds this product to your history and your food log.">
              {notSuitable ? (drink ? "Had it anyway? Log it" : "Ate it anyway? Log it") : drink ? "I had this: log it" : "I ate this: log it"}
            </button>
          </form>
        }
      />
      {(session.role === "admin" || session.role === "reviewer") && <StaffProductLinks productId={snap.product.id} />}
      {(advice.ask || advice.state === "offer") && (
        <AskFloat
          on={advice.ask}
          target={{ product: snap.product.id, for: who.personId ?? undefined }}
          productName={snap.product.name}
          suggestions={suggestedQuestions({ kind: snap.product.kind, who: who.who, others: who.people.filter((x) => x.id !== who.personId).map((x) => x.name), pack: packMode })}
          maxLength={MAX_QUESTION}
          maxPack={MAX_PACK}
          pack={packMode}
          who={who.who}
        />
      )}
    </div>
  );
}
