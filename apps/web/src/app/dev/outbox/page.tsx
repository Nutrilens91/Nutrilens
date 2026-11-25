import type { Metadata } from "next";
import { notFound } from "next/navigation";
import s from "@/components/ui.module.css";
import f from "@/components/forms.module.css";
import { config } from "@/server/config";
import { recentOutbox } from "@/server/ops";

export const metadata: Metadata = { title: "Dev outbox", robots: { index: false } };

/**
 * LOCAL DEVELOPMENT ONLY: shows emails and texts that would have been sent, so you can
 * click verification links without an email provider. Returns 404 in any production build.
 */
export default async function DevOutboxPage() {
  if (config.isProd) notFound();
  const rows = await recentOutbox();
  return (
    <main id="main" className={s.page}>
      <h1 className={s.h1}>Dev outbox</h1>
      <p className={s.lead}>Messages from the last 24 hours (newest first). Not available in production.</p>
      {rows.map((r) => (
        <section key={r.id} className={s.card}>
          <p className={s.kicker}>
            {r.channel} to {r.to} · {r.createdAt.toLocaleTimeString("en-NG")}
          </p>
          {r.subject && <p className={s.cardTitle}>{r.subject}</p>}
          <p className={f.mono}>{r.body}</p>
        </section>
      ))}
    </main>
  );
}
