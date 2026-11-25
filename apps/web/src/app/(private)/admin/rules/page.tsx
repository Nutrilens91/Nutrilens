import type { Metadata } from "next";
import Link from "next/link";
import f from "@/components/forms.module.css";
import s from "@/components/ui.module.css";
import { DEFAULT_RULES } from "@nutrilens/rules";
import { getActiveRules, listRulesVersions } from "@/server/rules-store";
import { requireStaff } from "@/server/session";

export const metadata: Metadata = { title: "Rules", robots: { index: false } };

/** "2026.11.4" is older than "2026.11.6" (compared number by number). */
function olderThan(a: string, b: string): boolean {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
}

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** A4: rules versions. Drafts → impact preview → a second admin publishes. */
export default async function RulesPage({ searchParams }: Props) {
  const session = await requireStaff();
  const [active, versions] = await Promise.all([getActiveRules(), listRulesVersions()]);
  const sp = await searchParams;
  return (
    <div className={s.page}>
      <h1 className={s.h1}>Rules</h1>
      {sp.m === "discarded" && (
        <p role="status" className={f.success}>
          Draft discarded.
        </p>
      )}
      <p className={s.lead}>
        Live now: <strong>{active.version}</strong>
        {versions.some((v) => v.status === "published") ? "" : " (built in)"}. Every result records the version it used.
      </p>
      {versions.some((v) => v.status === "published") && olderThan(active.version, DEFAULT_RULES.version) && (
        // Audit M9: the live version loads with the code's newer built-in words and effects, so
        // results say "rules version X (engine Y)". Publishing a fresh version records it properly.
        <p role="status" className={s.note}>
          The code carries rules {DEFAULT_RULES.version}, newer than the live {active.version}. Results already use the newer
          built-in word lists and effects. Publish a new version so the recorded version matches, and record a new dietitian
          sign-off for it.
        </p>
      )}
      {session.role === "admin" ? (
        <Link className={s.btn} href="/admin/rules/new">
          New draft from the live rules
        </Link>
      ) : (
        <p className={s.note}>Only admins can change the rules. Changes need dietitian sign-off before launch.</p>
      )}
      {versions.map((v) => (
        <Link key={v.id} href={`/admin/rules/${v.id}`} className={s.listItem}>
          <span>
            <span className={s.listTitle}>{v.version}</span>
            <br />
            <span className={s.listSub}>{v.notes.slice(0, 120) || "No notes"}</span>
          </span>
          <span className={s.listSub}>
            {v.status}
            {v.publishedAt ? ` ${v.publishedAt.toLocaleDateString("en-NG", { dateStyle: "medium" })}` : ""}
          </span>
        </Link>
      ))}
    </div>
  );
}
