import { Suspense } from "react";
import Link from "next/link";
import type { Advice } from "@/server/ai-advice";
import r from "./result.module.css";
import s from "./ui.module.css";

/**
 * "What I would do": advice written by AI for this person about this product (ai-advice.ts),
 * under the day verdict. It streams in, so the verdict above is never held up by it, and it is
 * only rendered for someone who ticked "Write advice for me with AI".
 *
 * mode "pack": the rules gave no day verdict (or NutriLens has no record of the product), so the
 * advice is what to avoid and what to read on the pack, with a way to say what the pack says
 * (`tellHref`: the Ask page with its pack box open).
 */
export function AdviceSection({ advice, who, mode = "day", tellHref }: { advice: Promise<Advice | null>; who: string | null; mode?: "day" | "pack"; tellHref?: string }) {
  return (
    <section id="advice" className={s.card} aria-labelledby="advice-h">
      <h2 id="advice-h" className={s.cardTitle}>
        {mode === "pack" ? `Check the pack for ${who ?? "yourself"}` : "What I would do"}
      </h2>
      <Suspense
        fallback={
          <p className={s.note} role="status">
            Writing advice for {who ?? "you"}…
          </p>
        }
      >
        <Tips advice={advice} who={who} tellHref={tellHref} />
      </Suspense>
    </section>
  );
}

const TipList = ({ items }: { items: Advice["tips"] }) => (
  <ol className={r.tips}>
    {items.map((t) => (
      <li key={t.title}>
        <span>
          <strong>{t.title}</strong> {t.text}
        </span>
      </li>
    ))}
  </ol>
);

async function Tips({ advice, who, tellHref }: { advice: Promise<Advice | null>; who: string | null; tellHref?: string }) {
  const a = await advice;
  if (!a || (!a.tips.length && !a.avoid.length)) return <p className={s.note}>Advice isn&apos;t available right now. The result above is complete without it.</p>;
  if (a.kind === "pack")
    return (
      <>
        {a.avoid.length > 0 && (
          <div data-advice="avoid">
            <h3 className={r.tipsHead}>What to avoid</h3>
            <TipList items={a.avoid} />
          </div>
        )}
        {a.tips.length > 0 && (
          <div data-advice="check">
            <h3 className={r.tipsHead}>What to read on the pack</h3>
            <TipList items={a.tips} />
          </div>
        )}
        {tellHref && (
          <p>
            <Link className={s.btn} href={tellHref} prefetch={false}>
              Tell me what the pack says
            </Link>
          </p>
        )}
        <p className={s.note}>
          Written by AI from {who ? `${who}'s` : "your"} profile. NutriLens couldn&apos;t check this product and the AI hasn&apos;t seen the pack: this
          is what to look for, not a result. Type what the pack says and NutriLens&apos;s <Link href="/rules">published rules</Link> check it against{" "}
          {who ? `${who}'s` : "your"} allergies before the AI answers. Product information, not medical advice.
        </p>
      </>
    );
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

/**
 * "AI review": concerns the AI raised on top of the rules' verdict (owner's decision, 2026-12-24:
 * the rules decide and the AI may add caution). Straight under the verdict, and only when there
 * is one. It can add a caution, never remove one or upgrade a verdict.
 */
export function AiReview({ advice, who }: { advice: Promise<Advice | null>; who?: string | null }) {
  return (
    <Suspense fallback={null}>
      <Review advice={advice} who={who ?? null} />
    </Suspense>
  );
}

async function Review({ advice, who }: { advice: Promise<Advice | null>; who: string | null }) {
  const concerns = (await advice)?.concerns ?? [];
  if (!concerns.length) return null;
  const avoid = concerns.some((c) => c.level === "avoid");
  return (
    <section className={`${s.status} ${avoid ? s.bad : s.warn}`} aria-labelledby="ai-review" role="note">
      <div>
        <p className={s.statusKicker}>AI review</p>
        <h2 id="ai-review" className={s.statusLabel}>
          {avoid ? `This may not suit ${who ?? "you"}` : "Take care with this one"}
        </h2>
      </div>
      <ul className={s.evidence}>
        {concerns.map((c) => (
          <li key={c.about}>
            <strong>{c.about}:</strong> {c.text}
          </li>
        ))}
      </ul>
      <p className={s.note}>The AI adds this on top of the result above. It can add a caution, never remove one. Check the pack.</p>
    </section>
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
