import s from "./ui.module.css";

export function ComingSoon({ title, phase, children }: { title: string; phase: string; children: React.ReactNode }) {
  return (
    <div className={s.page}>
      <h1 className={s.h1}>{title}</h1>
      <div className={s.card}>
        <p className={s.cardTitle}>Arrives in {phase}</p>
        <p className={s.lead}>{children}</p>
      </div>
    </div>
  );
}
