import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { ExplainSection } from "@/components/ai-explanation";
import { optionCount } from "@/components/better-options";
import { ResultView } from "@/components/result-view";
import { SaveButton } from "@/components/save-button";
import s from "@/components/ui.module.css";
import { getProductById, isSaved, liveResult, recordOptionEvent } from "@/server/dal";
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
  const [snap, saved, rules] = await Promise.all([liveResult(session, found.product.id), isSaved(session, found.product.id), getActiveRules()]);
  if (!snap) notFound();
  // With better options on offer, those are the main step; keeping this result is the second.
  const hasBetter = optionCount(snap) > 0;
  const drink = snap.product.kind === "drink";
  const notSuitable = snap.assessment.status === "not_suitable";
  return (
    <div className={s.page}>
      <ResultView
        snap={snap}
        live
        rules={rules}
        explain={<ExplainSection input={explainInput(snap.product, snap.assessment, snap.generalScore)} requested={explain} href={`/result/${snap.product.id}?explain=1#explain`} />}
        actions={<SaveButton productId={snap.product.id} saved={saved} next={`/result/${snap.product.id}`} />}
        // Keeps the result in History and opens its log panel (B2).
        nextStep={
          <form method="post" action="/api/scans" className={s.listForm}>
            <input type="hidden" name="productId" value={snap.product.id} />
            <input type="hidden" name="method" value="search" />
            <input type="hidden" name="then" value="log" />
            <button type="submit" className={hasBetter || notSuitable ? s.btnSecondary : s.btn} title="Adds this product to your history and your food log.">
              {notSuitable ? (drink ? "Had it anyway? Log it" : "Ate it anyway? Log it") : drink ? "I had this: log it" : "I ate this: log it"}
            </button>
          </form>
        }
      />
      {(session.role === "admin" || session.role === "reviewer") && <StaffProductLinks productId={snap.product.id} />}
    </div>
  );
}
