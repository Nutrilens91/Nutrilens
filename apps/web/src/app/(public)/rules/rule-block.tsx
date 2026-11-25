import type { RuleSource } from "@nutrilens/rules";
import s from "@/components/ui.module.css";

/** One condition's rules: what is checked, what isn't, thresholds and sources. */
export function RuleBlock({ title, rule }: { title: string; rule: RuleSource }) {
  const list = (head: string, items: readonly string[]) => (
    <>
      <h3 className={s.listTitle}>{head}</h3>
      <ul>
        {items.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
    </>
  );
  return (
    <section className={s.card}>
      <h2 className={s.cardTitle}>{title}</h2>
      {list("What is checked", rule.checks)}
      {list("What can't be checked from the label", rule.notChecked)}
      {list("Thresholds", rule.thresholds)}
      {list("Sources", rule.sources)}
    </section>
  );
}
