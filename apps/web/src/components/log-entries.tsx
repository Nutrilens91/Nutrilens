import Link from "next/link";
import { amountLabel, formatNutrient } from "@/lib/intake-view";
import { formatWhen } from "@/lib/log-messages";
import l from "./log.module.css";
import s from "./ui.module.css";

export interface LogEntryView {
  id: string;
  scanId: string | null;
  productName: string;
  kind: "food" | "drink";
  packSize: number;
  quantity: number;
  eatenAt: Date;
  sugarsG: number | null;
  saltG: number | null;
  energyKcal: number | null;
}

/** A list of consumption-log entries, each with Edit and Delete (F13). Works without JavaScript. */
export function LogEntries({ entries, showProduct, next }: { entries: readonly LogEntryView[]; showProduct: boolean; next: string }) {
  return (
    <ul className={`${s.stack} ${l.list}`} aria-label="Logged entries">
      {entries.map((e) => (
        <li key={e.id} className={s.card}>
          <div className={l.entryRow}>
            <span>
              {showProduct &&
                (e.scanId ? (
                  <Link href={`/scans/${e.scanId}`} className={s.listTitle}>
                    {e.productName}
                  </Link>
                ) : (
                  <span className={s.listTitle}>{e.productName}</span>
                ))}
              {showProduct && <br />}
              <span className={s.listSub}>
                {formatWhen(e.eatenAt)} · {amountLabel(e.quantity, e.packSize, e.kind)}
              </span>
            </span>
          </div>
          <p className={s.note}>
            Sugar {formatNutrient(e.sugarsG, "g", false)} · Salt {formatNutrient(e.saltG, "g", false)} · {formatNutrient(e.energyKcal, "kcal", false)}
          </p>
          <div className={l.entryActions}>
            <Link href={`/insights/entry/${e.id}${next.startsWith("/scans/") ? "?from=scan" : ""}`}>Edit</Link>
            <form method="post" action={`/api/log/${e.id}`} className={l.inline}>
              <input type="hidden" name="_action" value="delete" />
              <input type="hidden" name="next" value={next} />
              <button type="submit" className={s.textButton}>
                Delete
              </button>
            </form>
          </div>
        </li>
      ))}
    </ul>
  );
}
