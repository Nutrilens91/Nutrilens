import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import f from "@/components/forms.module.css";
import { LabelPhotos } from "@/components/label-photos";
import { Pill } from "@/components/product-panels";
import s from "@/components/ui.module.css";
import { decodeEntities } from "@/lib/admin-text";
import { TRUST_LABEL } from "@/lib/catalogue-quality";
import { canSelfApprove, productPhotos, verificationQueue } from "@/server/catalogue-admin";
import { requireStaff } from "@/server/session";
import { dismissRecheckFromQueue, rejectFromQueue, verifyFromQueue } from "../actions";

export const metadata: Metadata = { title: "Verification queue", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const PAGE = 20;

const MESSAGES: Record<string, string> = {
  verified: "Marked as checked against pack and published.",
  pending: "Marked as checked. It goes live once another reviewer approves it (Pending changes).",
  removed: "Taken out of the catalogue. It can be restored from Removed products.",
  dismissed: "Flag dismissed: the record stays as it is.",
};

const SEVERITY_WORD = { high: "Re-check: high", medium: "Re-check" } as const;

const num = (v: number | null, unit: string) => (v === null ? "not on label" : `${v} ${unit}`);

/**
 * Verification queue (pending issues after Retest 4, F3): Community and Auto-checked products,
 * most looked-up first, with the label photos next to the record and Verify / Fix / Reject.
 * "No ingredient list" narrows it to the pack-check queue for restored products (A4).
 * Products the re-verification script flagged (scripts/ops/reverify-products.ts) come first, with
 * what it found; "Flagged" narrows the list to them.
 */
export default async function VerifyPage({ searchParams }: Props) {
  const session = await requireStaff();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.slice(0, 80) : "";
  const noIngredients = sp.missing === "ingredients";
  const flagged = sp.flagged === "1";
  const page = Math.max(1, Number(typeof sp.page === "string" ? sp.page : 1) || 1);
  const { items, total, flaggedTotal } = await verificationQueue({ q, noIngredients, flagged, limit: PAGE, offset: (page - 1) * PAGE });
  const photos = await productPhotos(session, items);
  const m = typeof sp.m === "string" ? MESSAGES[sp.m] : undefined;
  const selfApprove = canSelfApprove(session);
  const params = (o: Record<string, string>) => {
    const u = new URLSearchParams({ ...(q ? { q } : {}), ...(noIngredients ? { missing: "ingredients" } : {}), ...(flagged ? { flagged: "1" } : {}), ...o });
    const qs = u.toString();
    return `/admin/verify${qs ? `?${qs}` : ""}`;
  };
  const back = params(page > 1 ? { page: String(page) } : {});
  const pages = Math.max(1, Math.ceil(total / PAGE));

  return (
    <div className={s.pageWide}>
      <h1 className={s.h1}>Verification queue</h1>
      {m && (
        <p role="status" className={f.success}>
          {m}
        </p>
      )}
      <p className={s.note}>
        {total} product{total === 1 ? "" : "s"} not yet checked against a pack{q || noIngredients || flagged ? " (filtered)" : ""}: live products that are
        auto-checked imports or community data, counted as on the dashboard and Coverage. Most looked-up first. Verify when the record matches the
        pack exactly; Fix to correct it in the editor; Reject to take it out of the catalogue (it can be restored).
        {selfApprove ? " Second review is off: give a reason to publish straight away." : " A Verify waits for a second reviewer."}
      </p>
      {flaggedTotal > 0 && (
        <p className={s.note}>
          <strong>
            {flaggedTotal} flagged by re-verification
          </strong>{" "}
          (shown first): their record differs from Open Food Facts or Foodinfo, or has values that can&apos;t be right. Check the pack, then Fix
          or Verify; Dismiss when the record is right and the source is wrong.
        </p>
      )}
      <form method="get" action="/admin/verify" className={s.searchRow} role="search">
        <label className="visually-hidden" htmlFor="vq">
          Filter
        </label>
        <input id="vq" name="q" type="search" defaultValue={q} className={f.input} placeholder="Name, brand, barcode or id" />
        <label className={f.check}>
          <input type="checkbox" name="missing" value="ingredients" defaultChecked={noIngredients} />
          <span className={f.checkText}>No ingredient list only (pack-check queue)</span>
        </label>
        <label className={f.check}>
          <input type="checkbox" name="flagged" value="1" defaultChecked={flagged} />
          <span className={f.checkText}>Flagged by re-verification only</span>
        </label>
        <button className={s.btnSecondary} type="submit">
          Filter
        </button>
      </form>

      {items.length === 0 && <p className={s.lead}>Nothing to check here.</p>}
      {items.map((p) => (
        <section key={p.id} className={s.card} aria-labelledby={`vi-${p.id}`}>
          <h2 id={`vi-${p.id}`} className={s.cardTitle}>
            <Link href={`/admin/products/${p.id}`}>{decodeEntities(p.name)}</Link> · {decodeEntities(p.brand) || "no brand"}
          </h2>
          <p className={s.row3}>
            {p.recheck && <Pill tone={p.recheck.severity === "high" ? "bad" : "warn"}>{SEVERITY_WORD[p.recheck.severity]}</Pill>}
            <Pill tone="neutral">{TRUST_LABEL[p.trust]}</Pill>
            {p.restored && <Pill tone="neutral">Restored</Pill>}
            {!p.ingredientsText.trim() && <Pill tone="warn">No ingredient list</Pill>}
            <span className={s.listSub}>
              {p.barcode ?? "no barcode"} · {p.categoryId} · looked up {p.demand}× · {p.completeness} of 6 fields
            </span>
          </p>
          <div className={s.reviewGrid}>
            <LabelPhotos photos={photos.get(p.id) ?? []} open barcode={p.barcode} />
            <div className={s.stack}>
              {p.recheck && (
                <div>
                  <p className={s.note}>
                    <strong>Found by re-verification ({p.recheck.reportDate}):</strong>
                  </p>
                  <ul className={s.evidence}>
                    {p.recheck.findings.map((x, i) => (
                      <li key={i}>
                        {x.severity === "high" && <strong>High: </strong>}
                        {x.text} <span className={s.listSub}>({x.source})</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <p className={s.lead}>
                <strong>Ingredients:</strong> {decodeEntities(p.ingredientsText).trim() || "not on record"}
              </p>
              {p.mayContain && (
                <p className={s.note}>
                  <strong>May contain:</strong> {decodeEntities(p.mayContain)}
                </p>
              )}
              <p className={s.note}>
                Per 100: energy {num(p.nutr.energy_kcal, "kcal")} · fat {num(p.nutr.fat_g, "g")} · saturates {num(p.nutr.saturates_g, "g")} ·
                sugars {num(p.nutr.sugars_g, "g")} · salt {num(p.nutr.salt_g, "g")}
              </p>
              {p.pending ? (
                <p className={s.lead}>
                  A change is already waiting: see <Link href="/admin/pending">Pending changes</Link>.
                </p>
              ) : (
                <div className={s.grid3}>
                  <ActionForm action={verifyFromQueue.bind(null, p.id, back)} submitLabel="Verify">
                    {selfApprove && (
                      <label className={f.field}>
                        Reason to publish now (optional)
                        <input className={f.input} name="selfApproveReason" maxLength={480} minLength={5} placeholder="Checked against a pack bought in Lagos" />
                      </label>
                    )}
                  </ActionForm>
                  <Link className={s.btnSecondary} href={`/admin/products/${p.id}?check=1#edit`}>
                    Fix
                  </Link>
                  <ActionForm action={rejectFromQueue.bind(null, p.id, back)} submitLabel="Reject" secondary>
                    <label className={f.field}>
                      Reason (required)
                      <input className={f.input} name="reason" required minLength={3} maxLength={300} />
                    </label>
                  </ActionForm>
                  {p.recheck && (
                    <ActionForm action={dismissRecheckFromQueue.bind(null, p.id, back)} submitLabel="Dismiss flag" secondary>
                      <label className={f.field}>
                        Why the record is right (required)
                        <input className={f.input} name="note" required minLength={3} maxLength={300} placeholder="Matches the pack; the source is out of date" />
                      </label>
                    </ActionForm>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>
      ))}

      {pages > 1 && (
        <nav aria-label="Pages" className={s.row3}>
          {page > 1 && (
            <Link className={s.btnSecondary} href={params({ page: String(page - 1) })}>
              Previous
            </Link>
          )}
          <span className={s.listSub}>
            Page {page} of {pages}
          </span>
          {page < pages && (
            <Link className={s.btnSecondary} href={params({ page: String(page + 1) })}>
              Next
            </Link>
          )}
        </nav>
      )}
    </div>
  );
}
