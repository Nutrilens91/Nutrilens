import { Suspense } from "react";
import Link from "next/link";
import type { Advice } from "@/server/ai-advice";
import r from "./result.module.css";
import s from "./ui.module.css";

/**
 * "What I would do": advice written by AI for this person about this product (ai-advice.ts),
 * under the day verdict. It streams in, so the verdict above is never held up by it, and it is
 * only rendered for someone who ticked "Write advice for me with AI".
 */
export function AdviceSection({ advice, who }: { advice: Promise<Advice | null>; who: string | null }) {
  return (
    <section id="advice" className={s.card} aria-labelledby="advice-h">
      <h2 id="advice-h" className={s.cardTitle}>
        What I would do
      </h2>
      <Suspense
        fallback={
          <p className={s.note} role="status">
            Writing advice for {who ?? "you"}…
          </p>
        }
      >
        <Tips advice={advice} who={who} />
      </Suspense>
    </section>
  );
}

async function Tips({ advice, who }: { advice: Promise<Advice | null>; who: string | null }) {
  const a = await advice;
  if (!a) return <p className={s.note}>Advice isn&apos;t available right now. The result above is complete without it.</p>;
  return (
    <>
      <ol className={r.tips}>
        {a.tips.map((t) => (
          <li key={t.title}>
            <span>
              <strong>{t.title}</strong> {t.text}
            </span>
          </li>
        ))}
      </ol>
      {a.ingredients.length > 0 && (
        <details className={r.fold}>
          <summary>Ingredients you may not know ({a.ingredients.length})</summary>
          <dl className={r.foldBody}>
            {a.ingredients.map((i) => (
              <div key={i.name}>
                <dt>
                  <strong>{i.name}</strong>
                </dt>
                <dd>{i.text}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
      <p className={s.note}>
        Written by AI from this label, {who ? `${who}'s` : "your"} profile and food log, and checked against the label figures. The limits, the
        verdict and the allergy checks come from NutriLens&apos;s <Link href="/rules">published rules</Link>, not from AI. Product information,
        not medical advice.
      </p>
    </>
  );
}

/** One sentence under a better option on why it suits this person. Nothing until (and unless) there is one. */
export function OptionWhy({ advice, id }: { advice: Promise<Advice | null>; id: string }) {
  return (
    <Suspense fallback={null}>
      <Why advice={advice} id={id} />
    </Suspense>
  );
}

async function Why({ advice, id }: { advice: Promise<Advice | null>; id: string }) {
  const text = (await advice)?.options[id];
  return text ? <p className={r.optionWhy}>{text}</p> : null;
}

/** The adviser is there but the person hasn't ticked the box: say what it is and what it would send. */
export function AdviceOffer() {
  return (
    <section className={s.card} aria-labelledby="advice-offer">
      <h2 id="advice-offer" className={s.cardTitle}>
        Advice written for you
      </h2>
      <div className={r.explainAsk}>
        <p className={s.note}>
          What to do with this product today, and why each better option suits you, written by AI from your profile and food log. It is
          off until you turn it on, because it sends your health needs to our AI provider.
        </p>
        <Link className={s.btnSecondary} href="/profile#privacy">
          Turn on AI advice
        </Link>
      </div>
    </section>
  );
}
