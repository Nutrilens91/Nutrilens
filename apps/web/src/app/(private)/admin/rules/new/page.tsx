import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SENSITIVITIES } from "@nutrilens/rules";
import { RulesEditor } from "@/components/rules-editor";
import s from "@/components/ui.module.css";
import { rulesToFields } from "@/lib/rules-form";
import { getActiveRules } from "@/server/rules-store";
import { requireStaff } from "@/server/session";
import { saveRulesDraft } from "../../actions";

export const metadata: Metadata = { title: "New rules draft", robots: { index: false } };

export default async function NewRulesDraftPage() {
  const session = await requireStaff();
  if (session.role !== "admin") notFound();
  const active = await getActiveRules();
  return (
    <div className={s.page}>
      <h1 className={s.h1}>New rules draft</h1>
      <p className={s.lead}>Starts from the live rules ({active.version}). Nothing changes for anyone until a second admin publishes it.</p>
      <RulesEditor
        action={saveRulesDraft.bind(null, null)}
        initial={rulesToFields(active)}
        lexicons={SENSITIVITIES.map((id) => ({ id, label: active.lexicons[id].label }))}
      />
    </div>
  );
}
