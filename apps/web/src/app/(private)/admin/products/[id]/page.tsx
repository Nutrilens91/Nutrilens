import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import f from "@/components/forms.module.css";
import { LabelReadingPanel } from "@/components/label-reading-panel";
import { ProductEditor } from "@/components/product-editor";
import s from "@/components/ui.module.css";
import { factFields, fieldsFromVersion, parseProductInput, secondReviewReasons } from "@/lib/product-form";
import { listCategories } from "@/server/catalogue";
import { foreignIngredientLanguage, parseIngredients } from "@nutrilens/rules";
import { adminGetProduct } from "@/server/catalogue-admin";
import { labelReaderProvider } from "@/server/label-reader";
import { getReading } from "@/server/label-readings";
import { requireStaff } from "@/server/session";
import { approve, confirmReading, merge, readLabelNow, reject, rejectReading, saveProduct } from "../../actions";

export const metadata: Metadata = { title: "Edit product", robots: { index: false } };

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const MESSAGES: Record<string, string> = {
  live: "Saved and published.",
  pending: "Saved. It goes live once another reviewer approves it.",
  approved: "Approved and published.",
  rejected: "Rejected.",
  merged: "Merged. The old product now redirects here.",
  read: "The label was read. Compare the English list with the pack before confirming it.",
  reading_confirmed: "Confirmed. Results are now read from the English list.",
  reading_rejected: "Reading rejected.",
};

const fmt = (v: number | null, unit: string) => (v === null ? "–" : `${v} ${unit}`);

export default async function AdminProductPage({ params, searchParams }: Props) {
  const session = await requireStaff();
  const data = await adminGetProduct((await params).id);
  if (!data) notFound();
  const sp = await searchParams;
  const m = typeof sp.m === "string" ? MESSAGES[sp.m] : undefined;
  const { product: p, versions, live, pending } = data;
  const categories = await listCategories();
  const latest = live ?? versions[0] ?? null;
  // The live label text: can the rules engine read it, and is there an English reading of it?
  const reading = live?.ingredientsText ? await getReading(live.ingredientsText, live.mayContain) : null;
  const unreadableAs = live?.ingredientsText ? foreignIngredientLanguage(parseIngredients(live.ingredientsText).items.map((i) => i.text)) : null;

  let reasons: string[] = [];
  if (pending) {
    const parsed = parseProductInput({ ...fieldsFromVersion(pending), verify: pending.verifies ? "yes" : "" });
    const nutr = { energy_kcal: pending.energyKcal, fat_g: pending.fatG, saturates_g: pending.saturatesG, sugars_g: pending.sugarsG, salt_g: pending.saltG };
    reasons = parsed.ok
      ? secondReviewReasons(
          live
            ? {
                kind: live.kind,
                ingredientsText: live.ingredientsText,
                mayContain: live.mayContain,
                categoryId: live.categoryId,
                nutr: { energy_kcal: live.energyKcal, fat_g: live.fatG, saturates_g: live.saturatesG, sugars_g: live.sugarsG, salt_g: live.saltG },
              }
            : null,
          parsed.value,
          nutr,
          p.status === "verified",
        )
      : [];
  }

  return (
    <div className={s.page}>
      <p className={s.kicker}>
        {p.id} · {p.status} · {p.source === "off" ? "from Open Food Facts" : p.source === "foodinfo" ? "from Foodinfo" : "NutriLens"}
        {p.barcode ? ` · ${p.barcode}` : ""}
      </p>
      <h1 className={s.h1}>{latest?.name ?? p.id}</h1>
      {m && (
        <p role="status" className={f.success}>
          {m}
        </p>
      )}
      {p.mergedIntoId && (
        <p className={s.banner}>
          Merged into <Link href={`/admin/products/${p.mergedIntoId}`}>{p.mergedIntoId}</Link>.
        </p>
      )}
      {live && p.status !== "pending" && (
        <p>
          <Link href={`/p/${p.id}`}>View public page</Link>
        </p>
      )}

      {pending && (
        <section className={s.card} aria-labelledby="pending">
          <h2 id="pending" className={s.cardTitle}>
            Change waiting for approval (v{pending.versionNo})
          </h2>
          <p className={s.note}>Why it needs a second reviewer: {reasons.join("; ") || "safety-relevant change"}.</p>
          <VersionTable before={live} after={pending} />
          {pending.problems.length > 0 && (
            <div className={f.error}>
              <p>Plausibility checks:</p>
              <ul>
                {pending.problems.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            </div>
          )}
          {pending.createdBy === session.userId ? (
            <p className={s.lead}>You made this change, so another reviewer has to approve it (four-eyes rule).</p>
          ) : (
            <ActionForm action={approve.bind(null, pending.id)} submitLabel="Approve and publish">
              <label className={f.field}>
                Note (optional)
                <input className={f.input} name="note" maxLength={500} />
              </label>
            </ActionForm>
          )}
          <ActionForm action={reject.bind(null, pending.id)} submitLabel={pending.createdBy === session.userId ? "Withdraw my change" : "Reject"} secondary>
            <label className={f.field}>
              Reason (required)
              <input className={f.input} name="reason" required minLength={3} maxLength={500} />
            </label>
          </ActionForm>
        </section>
      )}

      {live && !p.mergedIntoId && (
        <LabelReadingPanel
          original={live.ingredientsText}
          mayContain={live.mayContain}
          unreadableAs={unreadableAs}
          reading={reading}
          canRead={labelReaderProvider() !== "none"}
          onRead={readLabelNow.bind(null, p.id)}
          onConfirm={confirmReading.bind(null, p.id)}
          onReject={rejectReading.bind(null, p.id)}
        />
      )}

      {!pending && !p.mergedIntoId && latest && (
        <section className={s.card} aria-labelledby="edit">
          <h2 id="edit" className={s.cardTitle}>
            Edit (creates version {(versions[0]?.versionNo ?? 0) + 1})
          </h2>
          <ProductEditor
            action={saveProduct}
            categories={categories}
            initial={{ ...fieldsFromVersion(latest), ...factFields(p) }}
            productId={p.id}
            baseVersionId={p.currentVersionId}
            barcodeLocked={p.barcode}
            verified={p.status === "verified"}
          />
        </section>
      )}

      <section className={s.card} aria-labelledby="versions">
        <h2 id="versions" className={s.cardTitle}>
          Versions
        </h2>
        <table className={s.table}>
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Status</th>
              <th scope="col">Source</th>
              <th scope="col">Created</th>
              <th scope="col">Review</th>
            </tr>
          </thead>
          <tbody>
            {versions.map((v) => (
              <tr key={v.id}>
                <td>v{v.versionNo}</td>
                <td>{v.status}</td>
                <td>{v.source}</td>
                <td>{v.createdAt.toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" })}</td>
                <td>
                  {v.reviewedAt ? v.reviewedAt.toLocaleDateString("en-NG", { dateStyle: "medium" }) : v.needsSecondReview ? "–" : "not needed"}
                  {v.reviewNote ? `: ${v.reviewNote}` : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {session.role === "admin" && !p.mergedIntoId && (
        <section className={s.card} aria-labelledby="merge">
          <h2 id="merge" className={s.cardTitle}>
            Merge duplicate
          </h2>
          <p className={s.note}>This product will redirect to the one you choose. Its history and versions are kept.</p>
          <ActionForm action={merge.bind(null, p.id)} submitLabel="Merge into…" secondary>
            <label className={f.field}>
              Product id to keep
              <input className={f.input} name="into" required pattern="[a-zA-Z0-9-]{2,80}" />
            </label>
          </ActionForm>
        </section>
      )}
    </div>
  );
}

type V = NonNullable<Awaited<ReturnType<typeof adminGetProduct>>>["versions"][number];

function VersionTable({ before, after }: { before: V | null; after: V }) {
  const rows: [string, string, string][] = [
    ["Name", before?.name ?? "–", after.name],
    ["Brand", before?.brand ?? "–", after.brand],
    ["Category", before?.categoryId ?? "–", after.categoryId],
    ["Kind", before?.kind ?? "–", after.kind],
    ["Pack size", fmt(before?.packSize ?? null, ""), fmt(after.packSize, "")],
    ["Ingredients", before?.ingredientsText || "–", after.ingredientsText || "–"],
    ["May contain", before?.mayContain || "–", after.mayContain || "–"],
    ["Energy (kcal/100)", fmt(before?.energyKcal ?? null, ""), fmt(after.energyKcal, "")],
    ["Fat (g/100)", fmt(before?.fatG ?? null, ""), fmt(after.fatG, "")],
    ["Saturates (g/100)", fmt(before?.saturatesG ?? null, ""), fmt(after.saturatesG, "")],
    ["Sugars (g/100)", fmt(before?.sugarsG ?? null, ""), fmt(after.sugarsG, "")],
    ["Salt (g/100)", fmt(before?.saltG ?? null, ""), fmt(after.saltG, "")],
    ["Verified", before ? (before.verifies ? "yes" : "no") : "–", after.verifies ? "yes" : "no"],
  ];
  return (
    <table className={s.table}>
      <thead>
        <tr>
          <th scope="col">Field</th>
          <th scope="col">Live now</th>
          <th scope="col">Proposed</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([k, a, b]) => (
          <tr key={k}>
            <th scope="row">{k}</th>
            <td>{a}</td>
            <td className={a !== b ? s.lower : undefined}>{b}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
