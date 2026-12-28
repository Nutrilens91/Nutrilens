import { Suspense } from "react";
import Link from "next/link";
import { explainerOn, explainResult, type ExplainInput } from "@/server/explain";
import { ResultRow } from "./result-row";
import r from "./result.module.css";
import s from "./ui.module.css";

/**
 * "Explain this result" (blueprint §8): a plain-language explanation written by AI, on request
 * only. Shown under the verdict; never replaces it. Renders nothing when explanations are off.
 *
 * `href`: this page with `explain=1` added (keep the rest of its query). The explanation streams
 * in, so the result above is never held up by it.
 *
 * `row`: on the result page, one row of the reference list until it is asked for.
 */
export function ExplainSection({ input, requested, href, row = false }: { input: ExplainInput; requested: boolean; href: string; row?: boolean }) {
  if (!explainerOn()) return null;
  if (row && !requested)
    return (
      <ResultRow id="explain" title="In plain words" fact="This result explained by AI">
        <Offer href={href} />
      </ResultRow>
    );
  return (
    <section id="explain" className={s.card} aria-labelledby="explain-h">
      <h2 id="explain-h" className={s.cardTitle}>
        In plain words
      </h2>
      {requested ? (
        <Suspense fallback={<p className={s.note} role="status">Writing an explanation of this result…</p>}>
          <Explanation input={input} />
        </Suspense>
      ) : (
        <Offer href={href} />
      )}
    </section>
  );
}

function Offer({ href }: { href: string }) {
  return (
    <>
          {/* One row and a short note until it is asked for (tester feedback
              2026-12-23: the result page was overwhelming). */}
          <div className={r.explainAsk}>
            <p className={s.note}>What this result means for you and any ingredients you may not recognise, explained by AI.</p>
            <Link className={s.btnSecondary} href={href} scroll={false}>
              Explain this result
            </Link>
          </div>
          {/* What is sent stays in view next to the button that sends it. */}
          <p className={s.note}>
            This sends the label facts and the reasons above to our AI provider. The reasons can name a health need you declared; your name,
            account and the rest of your profile are not sent. <Link href="/privacy">Privacy</Link>
          </p>
    </>
  );
}

async function Explanation({ input }: { input: ExplainInput }) {
  const e = await explainResult(input);
  if (!e) return <p className={s.note}>An explanation isn&apos;t available right now. The result above is complete without it.</p>;
  return (
    <>
      <p>{e.summary}</p>
      {e.points.length > 0 && (
        <ul>
          {e.points.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {e.ingredients.length > 0 && (
        <>
          <p className={s.cardTitle}>Ingredients you may not know</p>
          <dl>
            {e.ingredients.map((i) => (
              <div key={i.name}>
                <dt>
                  <strong>{i.name}</strong>
                </dt>
                <dd>{i.text}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
      <p className={s.note}>
        Written by AI from the facts on this page. The verdict above comes from NutriLens&apos;s <Link href="/rules">published rules</Link>, not
        from AI. Product information, not medical advice.
      </p>
    </>
  );
}
