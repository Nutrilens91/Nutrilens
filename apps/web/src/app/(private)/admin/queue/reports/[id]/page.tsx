import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import f from "@/components/forms.module.css";
import s from "@/components/ui.module.css";
import { decodeEntities, productLabel } from "@/lib/admin-text";
import { TRUST_LABEL } from "@/lib/catalogue-quality";
import { REPORT_KIND_TEXT, reportStatusText } from "@/lib/submission-text";
import { listCategories } from "@/server/catalogue";
import { adminGetProduct } from "@/server/catalogue-admin";
import { catalogueTrust } from "@/server/catalogue-counts";
import { productNames } from "@/server/product-names";
import { getReportForReview } from "@/server/review";
import { requireStaff } from "@/server/session";
import { claimAction, releaseAction, removePhotoAction, resolveReportAction } from "../../../actions";

export const metadata: Metadata = { title: "Review report", robots: { index: false } };

type Props = { params: Promise<{ id: string }> };

const num = (v: number | null, unit: string) => (v === null ? "not on record" : `${v} ${unit}`);

/** F17 review: fix the product in the catalogue editor (four-eyes applies), then resolve. */
export default async function ReviewReportPage({ params }: Props) {
  const session = await requireStaff();
  const data = await getReportForReview(session, (await params).id);
  if (!data) notFound();
  const { report: r, photos } = data;
  // The product as it is now, next to the report (audit 2026-11-28, item 6).
  const [current, categories, names] = await Promise.all([adminGetProduct(r.productId), listCategories(), productNames([r.productId])]);
  const v = current?.live ?? current?.versions[0] ?? null;
  const label = productLabel(r.productId, names.get(r.productId));
  const trust = current && v ? catalogueTrust({ status: current.product.status, source: current.product.source, reviewNote: v.reviewNote }) : null;
  const categoryName = v ? (categories.find((c) => c.id === v.categoryId)?.name ?? v.categoryId) : "";
  const per = v ? (v.kind === "drink" ? "100 ml" : "100 g") : "";
  const seenVersion = r.productVersionId && current ? current.versions.find((x) => x.id === r.productVersionId) : null;
  const now = new Date();
  const mine = r.claimedBy === session.userId && !!r.claimedUntil && r.claimedUntil > now;
  const other = !!r.claimedBy && r.claimedBy !== session.userId && !!r.claimedUntil && r.claimedUntil > now;
  const here = `/admin/queue/reports/${r.id}`;
  const own = r.userId === session.userId;
  return (
    <div className={s.page}>
      <p className={s.kicker}>
        Report · {reportStatusText(r, now)} · {r.createdAt.toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" })}
      </p>
      <h1 className={s.h1}>{REPORT_KIND_TEXT[r.kind]}</h1>
      {r.kind === "allergen_missing" && (
        <p className={s.banner}>Safety report: check the label photo and the product&apos;s ingredients first.</p>
      )}
      <p>
        Product: <Link href={`/admin/products/${encodeURIComponent(r.productId)}`}>{label}</Link>{" "}
        <span className={s.listSub}>
          <span className={s.mono}>{r.productId}</span>
          {current ? (
            <>
              {" "}
              · <Link href={`/p/${encodeURIComponent(r.productId)}`}>public page</Link>
            </>
          ) : (
            " · no longer in the catalogue"
          )}
        </span>
      </p>
      {r.note && <blockquote className={s.card}>{r.note}</blockquote>}
      {current && v && (
        <section className={s.card} aria-labelledby="current-values">
          <h2 id="current-values" className={s.cardTitle}>
            The product now
          </h2>
          <p className={s.note}>
            {current.live ? `Live version v${v.versionNo}` : `No live version; newest is v${v.versionNo} (${v.status})`}
            {seenVersion && seenVersion.id !== v.id ? ` · the reporter saw v${seenVersion.versionNo}` : ""}
            {current.pending ? (
              <>
                {" "}
                · a change is waiting: <Link href="/admin/pending">Pending changes</Link>
              </>
            ) : (
              ""
            )}
          </p>
          <table className={s.table}>
            <tbody>
              <tr>
                <th scope="row">Name</th>
                <td>{decodeEntities(v.name)}</td>
              </tr>
              <tr>
                <th scope="row">Brand</th>
                <td>{decodeEntities(v.brand) || "–"}</td>
              </tr>
              <tr>
                <th scope="row">Category</th>
                <td>
                  {categoryName} ({v.kind})
                </td>
              </tr>
              <tr>
                <th scope="row">Pack / serving</th>
                <td>
                  {v.packSize ? `${v.packSize} ${v.kind === "drink" ? "ml" : "g"}` : "pack size not on record"} ·{" "}
                  {v.servingSize ? `serving ${v.servingSize} ${v.kind === "drink" ? "ml" : "g"}` : "no serving size"}
                </td>
              </tr>
              <tr>
                <th scope="row">Nutrition per {per}</th>
                <td>
                  energy {num(v.energyKcal, "kcal")} · fat {num(v.fatG, "g")} · saturates {num(v.saturatesG, "g")} · sugars {num(v.sugarsG, "g")} · salt{" "}
                  {num(v.saltG, "g")} · carbohydrate {num(v.carbsG, "g")} · protein {num(v.proteinG, "g")} · fibre {num(v.fibreG, "g")}
                  {v.labelBasis === "serving" ? " (label given per serving)" : ""}
                </td>
              </tr>
              <tr>
                <th scope="row">Ingredients</th>
                <td>{decodeEntities(v.ingredientsText).trim() || "not on record"}</td>
              </tr>
              <tr>
                <th scope="row">May contain</th>
                <td>{decodeEntities(v.mayContain).trim() || "–"}</td>
              </tr>
              <tr>
                <th scope="row">Trust level</th>
                <td>
                  {trust ? TRUST_LABEL[trust] : "–"} · status {current.product.status}
                </td>
              </tr>
              <tr>
                <th scope="row">Barcode</th>
                <td className={s.mono}>{current.product.barcode ?? "no barcode"}</td>
              </tr>
            </tbody>
          </table>
        </section>
      )}
      {photos.map((p) =>
        p.moderation === "removed" ? (
          <p key={p.id} className={s.note}>
            Photo removed.
          </p>
        ) : (
          <figure key={p.id} className={s.photo}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/api/photos/${p.id}`} alt="Photo sent with the report" width={p.width} height={p.height} />
            <form action={removePhotoAction.bind(null, p.id, here)}>
              <button className={s.textButton} type="submit">
                Remove (inappropriate)
              </button>
            </form>
          </figure>
        ),
      )}
      {own && <p className={s.banner}>You sent this report, so another reviewer has to close it.</p>}
      {other && <p className={s.banner}>Another reviewer is working on this.</p>}
      {r.status === "open" && !own && !mine && !other && <ActionForm action={claimAction.bind(null, "report", r.id)} submitLabel="Claim to review" />}
      {r.status === "open" && mine && (
        <>
          <p className={s.lead}>
            If the report is right, <Link href={`/admin/products/${r.productId}`}>edit the product</Link> (a second reviewer approves
            safety changes), then mark it resolved.
          </p>
          <ActionForm action={resolveReportAction.bind(null, r.id, "resolved")} submitLabel="Mark resolved">
            <label className={f.field}>
              What changed? (the reporter sees this)
              <input className={f.input} name="note" required minLength={3} maxLength={500} />
            </label>
          </ActionForm>
          <ActionForm action={resolveReportAction.bind(null, r.id, "dismissed")} submitLabel="Dismiss: no change needed" secondary>
            <label className={f.field}>
              Why? (the reporter sees this)
              <input className={f.input} name="note" required minLength={3} maxLength={500} />
            </label>
          </ActionForm>
          <form action={releaseAction.bind(null, "report", r.id)}>
            <button className={s.textButton} type="submit">
              Release without deciding
            </button>
          </form>
        </>
      )}
      {r.resolution && <p className={s.note}>Resolution: {r.resolution}</p>}
    </div>
  );
}
