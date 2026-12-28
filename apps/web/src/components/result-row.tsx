import r from "./result.module.css";

/**
 * One line of the result page's reference list: a title and its key fact, opening on a tap. The
 * fact is always in view, so a closed row still says what matters. `alert`: the fact needs acting
 * on (an ingredient that conflicts, a missing ingredient list).
 */
export function ResultRow({ id, title, fact, alert = false, open, children }: { id?: string; title: string; fact?: React.ReactNode; alert?: boolean; open?: boolean; children: React.ReactNode }) {
  return (
    <details id={id} className={`${r.fold} ${r.resultRow}`} open={open}>
      <summary>
        <h2>{title}</h2>
        {fact && <span className={alert ? r.rowAlert : r.rowFact}>{fact}</span>}
      </summary>
      <div className={r.foldBody}>{children}</div>
    </details>
  );
}
