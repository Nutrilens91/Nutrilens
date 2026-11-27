import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { ResultView } from "@/components/result-view";
import { SaveButton } from "@/components/save-button";
import s from "@/components/ui.module.css";
import { getProductById, isSaved, liveResult } from "@/server/dal";
import { getActiveRules } from "@/server/rules-store";
import { requireOnboarded } from "@/server/session";
import { StaffProductLinks } from "@/components/staff-links";

export const metadata: Metadata = { title: "Result", robots: { index: false } };

type Props = { params: Promise<{ id: string }> };

/**
 * A LIVE personal result (e.g. "See your match" from a public page, or an alternative).
 * Viewing it does not add to history; scanning, searching and re-checking do. Never cached (W1).
 * Logging what you ate needs a stored result, so "Did you eat this?" lives on /scans/[id] (B2).
 */
export default async function ResultPage({ params }: Props) {
  const session = await requireOnboarded();
  const id = (await params).id;
  const found = await getProductById(id);
  if (!found) notFound();
  if ("redirect" in found) redirect(`/result/${found.redirect}`);
  const [snap, saved, rules] = await Promise.all([liveResult(session, found.product.id), isSaved(session, found.product.id), getActiveRules()]);
  if (!snap) notFound();
  return (
    <div className={s.page}>
      <ResultView
        snap={snap}
        live
        rules={rules}
        actions={<SaveButton productId={snap.product.id} saved={saved} next={`/result/${snap.product.id}`} />}
      />
      <form method="post" action="/api/scans" className={s.listForm}>
        <input type="hidden" name="productId" value={snap.product.id} />
        <input type="hidden" name="method" value="search" />
        <button type="submit" className={s.btn}>
          Add to my history
        </button>
      </form>
      <p className={s.note}>Add it to your history to keep this result and log what you ate.</p>
      {(session.role === "admin" || session.role === "reviewer") && <StaffProductLinks productId={snap.product.id} />}
    </div>
  );
}
