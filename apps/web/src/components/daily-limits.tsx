import { dailyTargets, dayAmount, TRACKED_NAME, type HealthNeeds } from "@nutrilens/rules";
import s from "./ui.module.css";

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/**
 * The daily limits a profile leads to ("Your daily limits" on the profile; rules: targets.ts).
 * Worked out by the rules engine from the health needs and "About you"; nothing here is written
 * by a model. `name`: one of the people the account shops for.
 */
export function DailyLimits({ needs, name }: { needs: HealthNeeds; name?: string }) {
  const targets = dailyTargets(needs);
  return (
    <section className={s.card} aria-labelledby="limits">
      <h2 id="limits" className={s.cardTitle}>
        {name ? `${name}'s daily limits` : "Your daily limits"}
      </h2>
      {targets.applies ? (
        <>
          <dl className={s.rows}>
            {targets.list.map((t) => (
              <div key={t.nutrient} className={s.row}>
                <dt>
                  <strong>{cap(TRACKED_NAME[t.nutrient])}</strong>
                  <br />
                  <span className={s.note}>{t.personal && t.basis ? cap(t.basis) : "General limit"}</span>
                </dt>
                <dd>
                  <strong>{dayAmount(t.nutrient, t.amount)}</strong>
                </dd>
              </div>
            ))}
          </dl>
          <p className={s.note}>
            Every scan is measured against these, and against what {name ? `is logged for ${name}` : "you have already logged"} that day. Product
            information, not medical advice.
          </p>
        </>
      ) : (
        <p className={s.note}>{targets.note}</p>
      )}
    </section>
  );
}
