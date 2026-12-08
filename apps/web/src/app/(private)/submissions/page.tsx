import type { Metadata } from "next";
import Link from "next/link";
import f from "@/components/forms.module.css";
import { Pill } from "@/components/product-panels";
import s from "@/components/ui.module.css";
import { productLabel } from "@/lib/admin-text";
import { REPORT_KIND_TEXT, reportStatusText, SUBMISSION_STATUS } from "@/lib/submission-text";
import { productNames } from "@/server/product-names";
import { requireOnboarded } from "@/server/session";
import { listMyReports, listMySubmissions } from "@/server/submissions";

export const metadata: Metadata = { title: "My submissions", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const MESSAGES: Record<string, string> = {
  withdrawn: "Submission withdrawn.",
  report_sent: "Thanks. A reviewer will check your report.",
};

export default async function MySubmissionsPage({ searchParams }: Props) {
  const session = await requireOnboarded();
  const sp = await searchParams;
  const [subs, reports] = await Promise.all([listMySubmissions(session), listMyReports(session)]);
  const names = await productNames(reports.map((r) => r.productId));
  const now = new Date();
  const m = typeof sp.m === "string" ? MESSAGES[sp.m] : undefined;
  return (
    <div className={s.page}>
      <h1 className={s.h1}>My submissions</h1>
      {m && (
        <p role="status" className={f.success}>
          {m}
        </p>
      )}
      <Link className={s.btn} href="/submit">
        Add a product
      </Link>
      <section className={s.stack} aria-labelledby="subs">
        <h2 id="subs" className={s.cardTitle}>
          Products you sent
        </h2>
        {subs.length === 0 && <p className={s.lead}>When a barcode isn&apos;t found, you can send us photos and we&apos;ll add it.</p>}
        {subs.map((x) => {
          const st = SUBMISSION_STATUS[x.status]!;
          return (
            <Link key={x.id} href={`/submissions/${x.id}`} className={s.listItem}>
              <span>
                <span className={s.listTitle}>{x.fields.name || "New product"}</span>
                <br />
                <span className={s.listSub}>{x.createdAt.toLocaleDateString("en-NG", { dateStyle: "medium" })}</span>
              </span>
              <Pill tone={st.tone}>{st.label}</Pill>
            </Link>
          );
        })}
      </section>
      <section className={s.stack} aria-labelledby="reps">
        <h2 id="reps" className={s.cardTitle}>
          Problems you reported
        </h2>
        {reports.length === 0 && <p className={s.lead}>None yet.</p>}
        {reports.map((r) => (
          <div key={r.id} className={s.listItem}>
            <span>
              <span className={s.listTitle}>{REPORT_KIND_TEXT[r.kind]}</span>
              <br />
              <span className={s.listSub}>
                {/* The product by name, the id only when it's gone (audit 2026-11-28, item 4). */}
                {names.has(r.productId) ? (
                  <Link href={`/p/${encodeURIComponent(r.productId)}`}>{productLabel(r.productId, names.get(r.productId))}</Link>
                ) : (
                  <span className={s.mono}>{r.productId}</span>
                )}{" "}
                · {r.createdAt.toLocaleDateString("en-NG", { dateStyle: "medium" })}
                {r.resolution ? ` · ${r.resolution}` : ""}
              </span>
            </span>
            <span className={s.listSub}>{reportStatusText(r, now)}</span>
          </div>
        ))}
      </section>
    </div>
  );
}
