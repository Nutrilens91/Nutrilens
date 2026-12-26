import Link from "next/link";
import f from "./forms.module.css";
import r from "./result.module.css";
import s from "./ui.module.css";

/**
 * "Ask about this product" on a result: the suggested questions and a box for the person's own.
 * Both open the Ask page (a plain link and a plain GET form: they work without JavaScript), where
 * the conversation happens. Rendered only for someone who ticked "Write advice for me with AI".
 * `pack`: the rules gave no day verdict, so the first step offered is saying what the pack says.
 */
export function AskCard({ target, suggestions, maxLength, pack = false }: { target: { scan?: string; product?: string; for?: string }; suggestions: readonly string[]; maxLength: number; pack?: boolean }) {
  const query = (q?: string) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(target)) if (v) p.set(k, v);
    if (q) p.set("q", q);
    return `/ask?${p.toString()}`;
  };
  return (
    <section className={s.card} aria-labelledby="ask-h" id="ask">
      <h2 id="ask-h" className={s.cardTitle}>
        Ask about this product
      </h2>
      {pack && (
        <p>
          <Link className={s.btnSecondary} href={`${query()}&tell=1`} prefetch={false}>
            Tell me what the pack says
          </Link>
        </p>
      )}
      <div className={f.pills}>
        {suggestions.map((q) => (
          <Link key={q} href={query(q)} className={r.chatChip} prefetch={false}>
            {q}
          </Link>
        ))}
      </div>
      <form method="get" action="/ask" className={r.chatForm}>
        {Object.entries(target).map(([k, v]) => (v ? <input key={k} type="hidden" name={k} value={v} /> : null))}
        <label htmlFor="ask-q" className="visually-hidden">
          Your question
        </label>
        <input id="ask-q" className={f.input} name="q" maxLength={maxLength} minLength={3} required placeholder="Type your own question" autoComplete="off" />
        <button type="submit" className={s.btnSecondary}>
          Ask
        </button>
      </form>
    </section>
  );
}
