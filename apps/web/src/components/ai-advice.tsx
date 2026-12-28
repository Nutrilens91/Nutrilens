import { Suspense } from "react";
import Link from "next/link";
import { AskOpener } from "./ask-float";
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
 *
 * `brief`: the result page. The first tip shows and the rest open on a tap; what to avoid is
 * never folded.
 */
export function AdviceSection({ advice, who, mode = "day", tellHref, brief = false }: { advice: Promise<Advice | null>; who: string | null; mode?: "day" | "pack"; tellHref?: string; brief?: boolean }) {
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
        <Tips advice={advice} who={who} tellHref={tellHref} brief={brief} />
      </Suspense>
    </section>
  );
}

const TipList = ({ items, start }: { items: Advice["tips"]; start?: 2 }) => (
  <ol className={start ? `${r.tips} ${r.tipsRest}` : r.tips} start={start}>
    {items.map((t) => (
      <li key={t.title}>
        <span>
          <strong>{t.title}</strong> {t.text}
        </span>
      </li>
    ))}
  </ol>
);

/** `children` behind "n more tips" when `brief`; in place otherwise. */
const More = ({ brief, label, children }: { brief: boolean; label: string; children: React.ReactNode }) =>
  brief ? (
    <details className={r.fold}>
      <summary>{label}</summary>
      <div className={r.foldBody}>{children}</div>
    </details>
  ) : (
    <>{children}</>
  );

async function Tips({ advice, who, tellHref, brief }: { advice: Promise<Advice | null>; who: string | null; tellHref?: string; brief: boolean }) {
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
          <More brief={brief && a.avoid.length > 0} label={`What to read on the pack (${a.tips.length})`}>
            <div data-advice="check">
              {!(brief && a.avoid.length > 0) && <h3 className={r.tipsHead}>What to read on the pack</h3>}
              <TipList items={a.tips} />
            </div>
          </More>
        )}
        {tellHref && (
          <p>
            <AskOpener className={s.btnSecondary} href={tellHref}>
              Tell me what the pack says
            </AskOpener>
          </p>
        )}
        <p className={s.note}>
          Written by AI from {who ? `${who}'s` : "your"} profile. NutriLens couldn&apos;t check this product and the AI hasn&apos;t seen the pack: this
          is what to look for, not a result. Type what the pack says and NutriLens&apos;s <Link href="/rules">published rules</Link> check it against{" "}
          {who ? `${who}'s` : "your"} allergies before the AI answers. Product information, not medical advice.
        </p>
      </>
    );
  const rest = brief ? a.tips.slice(1) : [];
  return (
    <>
      <TipList items={brief ? a.tips.slice(0, 1) : a.tips} />
      {rest.length > 0 && (
        <details className={r.fold}>
          <summary>{rest.length === 1 ? "1 more tip" : `${rest.length} more tips`}</summary>
          <TipList items={rest} start={2} />
        </details>
      )}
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
 * is one. It can add a caution, never remove one or upgrade a verdict. Sits inside the verdict card
 * (2026-12-28), on its own ground so it reads on any tone, and is never folded.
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
    <section className={`${r.inset} ${avoid ? r.insetBad : ""}`} aria-labelledby="ai-review" role="note">
      <h3 id="ai-review" className={s.cardTitle}>
        AI caution: {avoid ? `this may not suit ${who ?? "you"}` : "take care with this one"}
      </h3>
      <ul className={s.evidence}>
        {concerns.map((c) => (
          <li key={c.about}>
            <strong>{c.about}:</strong> {c.text}
          </li>
        ))}
      </ul>
      <p className={s.note}>Added by AI on top of the rules&apos; result. Check the pack.</p>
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
