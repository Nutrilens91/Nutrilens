import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DEFAULT_RULES, SENSITIVITIES, upgradeRulesConfig, validateRulesConfig } from "@nutrilens/rules";
import { ActionForm } from "@/components/action-form";
import f from "@/components/forms.module.css";
import { RulesEditor } from "@/components/rules-editor";
import s from "@/components/ui.module.css";
import { rulesToFields } from "@/lib/rules-form";
import { getRulesVersion, previewImpact } from "@/server/rules-store";
import { requireStaff } from "@/server/session";
import { discardRulesAction, publishRulesAction, saveRulesDraft } from "../../actions";

export const metadata: Metadata = { title: "Rules version", robots: { index: false } };

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function RulesVersionPage({ params, searchParams }: Props) {
  const session = await requireStaff();
  const row = await getRulesVersion((await params).id);
  if (!row) notFound();
  const sp = await searchParams;
  const parsed = validateRulesConfig(upgradeRulesConfig(row.config), DEFAULT_RULES);
  const rules = parsed.ok ? parsed.rules : DEFAULT_RULES;
  const isDraft = row.status === "draft";
  const impact = isDraft ? await previewImpact(row.id) : null;
  const admin = session.role === "admin";
  const changed = impact?.report.profiles.filter((p) => p.changed > 0) ?? [];

  return (
    <div className={s.page}>
      <p className={s.kicker}>
        {row.status} · created {row.createdAt.toLocaleDateString("en-NG", { dateStyle: "medium" })}
      </p>
      <h1 className={s.h1}>Rules {row.version}</h1>
      {sp.m === "saved" && (
        <p role="status" className={f.success}>
          Draft saved. Check the impact below.
        </p>
      )}
      {sp.m === "published" && (
        <p role="status" className={f.success}>
          Published. New results use {row.version} within 30 seconds; stored results show &ldquo;rules were updated&rdquo;.
        </p>
      )}

      {impact && (
        <section className={s.card} aria-labelledby="impact">
          <h2 id="impact" className={s.cardTitle}>
            Impact preview: {impact.from} → {impact.to}
          </h2>
          <p className={s.note}>
            Checked against all {impact.report.products} live products, one health need at a time. General rating changes:{" "}
            {impact.report.generalChanged}.
          </p>
          {changed.length === 0 ? (
            <p>No product results change.</p>
          ) : (
            <table className={s.table}>
              <thead>
                <tr>
                  <th scope="col">Need</th>
                  <th scope="col">Products changing</th>
                  <th scope="col">Examples</th>
                </tr>
              </thead>
              <tbody>
                {changed.map((p) => (
                  <tr key={p.key}>
                    <th scope="row">{p.label}</th>
                    <td>
                      {p.changed} ({p.stricter} stricter, {p.looser} looser)
                    </td>
                    <td>
                      {p.examples.map((e) => (
                        <span key={e.productId}>
                          {e.name}: {e.before} → {e.after}
                          <br />
                        </span>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {changed.some((p) => p.looser > 0) && (
            <p className={s.banner}>Some results get looser (less cautious). Make sure that&apos;s intended and signed off by the dietitian.</p>
          )}
        </section>
      )}

      {isDraft && admin && (
        <div className={s.row3}>
          {row.createdBy === session.userId ? (
            <p className={s.lead}>You wrote this draft, so another admin has to publish it.</p>
          ) : (
            <ActionForm action={publishRulesAction.bind(null, row.id)} submitLabel={`Publish ${row.version}`} />
          )}
          <ActionForm action={discardRulesAction.bind(null, row.id)} submitLabel="Discard draft" secondary />
        </div>
      )}

      {row.notes && <p className={s.lead}>{row.notes}</p>}
      <RulesEditor
        action={saveRulesDraft.bind(null, row.id)}
        initial={{ ...rulesToFields(rules), notes: row.notes }}
        lexicons={SENSITIVITIES.map((id) => ({ id, label: rules.lexicons[id].label }))}
        readOnly={!isDraft || !admin}
      />
    </div>
  );
}
