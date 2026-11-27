import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import f from "@/components/forms.module.css";
import { LabelPhotos } from "@/components/label-photos";
import { Pill } from "@/components/product-panels";
import s from "@/components/ui.module.css";
import { TRUST_LABEL } from "@/lib/catalogue-quality";
import { canSelfApprove, productPhotos, verificationQueue } from "@/server/catalogue-admin";
import { requireStaff } from "@/server/session";
import { rejectFromQueue, verifyFromQueue } from "../actions";

export const metadata: Metadata = { title: "Verification queue", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const PAGE = 20;

const MESSAGES: Record<string, string> = {
  verified: "Marked as checked against pack and published.",
  pending: "Marked as checked. It goes live once another reviewer approves it (Pending changes).",
  removed: "Taken out of the catalogue. It can be restored from Removed products.",
};

const num = (v: number | null, unit: string) => (v === null ? "not on label" : `${v} ${unit}`);

/**
 * Verification queue (pending issues after Retest 4, F3): Community and Auto-checked products,
 * most looked-up first, with the label photos next to the record and Verify / Fix / Reject.
 * "No ingredient list" narrows it to the pack-check queue for restored products (A4).
 */
export default async function VerifyPage({ searchParams }: Props) {
  const session = await requireStaff();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.slice(0, 80) : "";
  const noIngredients = sp.missing === "ingredients";
  const page = Math.max(1, Number(typeof sp.page === "string" ? sp.page : 1) || 1);
  const { items, total } = await verificationQueue({ q, noIngredients, limit: PAGE, offset: (page - 1) * PAGE });
  const photos = await productPhotos(session, items);
  const m = typeof sp.m === "string" ? MESSAGES[sp.m] : undefined;
  const selfApprove = canSelfApprove(session);
  const params = (o: Record<string, string>) => {
    const u = new URLSearchParams({ ...(q ? { q } : {}), ...(noIngredients ? { missing: "ingredients" } : {}), ...o });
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
        {total} product{total === 1 ? "" : "s"} not yet checked against a pack, most looked-up first. Verify when the record matches the
        pack exactly; Fix to correct it in the editor; Reject to take it out of the catalogue (it can be restored).
        {selfApprove ? " Second review is off: give a reason to publish straight away." : " A Verify waits for a second reviewer."}
      </p>
      <form method="get" action="/admin/verify" className={s.searchRow} role="search">
        <label className="visually-hidden" htmlFor="vq">
          Filter
        </label>
        <input id="vq" name="q" type="search" defaultValue={q} className={f.input} placeholder="Name, brand, barcode or id" />
        <label className={f.check}>
          <input type="checkbox" name="missing" value="ingredients" defaultChecked={noIngredients} />
          <span className={f.checkText}>No ingredient list only (pack-check queue)</span>
        </label>
        <button className={s.btnSecondary} type="submit">
          Filter
        </button>
      </form>

      {items.length === 0 && <p className={s.lead}>Nothing to check here.</p>}
      {items.map((p) => (
        <section key={p.id} className={s.card} aria-labelledby={`vi-${p.id}`}>
          <h2 id={`vi-${p.id}`} className={s.cardTitle}>
            <Link href={`/admin/products/${p.id}`}>{p.name}</Link> · {p.brand || "no brand"}
          </h2>
          <p className={s.row3}>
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
              <p className={s.lead}>
                <strong>Ingredients:</strong> {p.ingredientsText.trim() || "not on record"}
              </p>
              {p.mayContain && (
                <p className={s.note}>
                  <strong>May contain:</strong> {p.mayContain}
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
