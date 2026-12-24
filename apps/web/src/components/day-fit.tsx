"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { dayFit, type DayVerdict } from "@nutrilens/rules";
import { newClientId, sendLog } from "@/lib/log-queue";
import type { DayContext } from "@/server/personal-context";
import f from "./forms.module.css";
import r from "./result.module.css";
import s from "./ui.module.css";

const TONE: Record<DayVerdict, "good" | "warn" | "bad"> = { good: "good", tight: "warn", over: "bad" };
/** How many limits the day card shows: the ones this product uses most of. */
const BARS = 3;

/**
 * "For you, today" (personal nutrition AI plan, 2026-12-23): the verdict for the amount the
 * person is about to eat, against their daily limits and what they have logged today. Choosing
 * another amount changes the verdict, the sentence and the bars at once: all of it is the rules
 * engine's dayFit(), run here on the numbers the server sent. Nothing in this card is written by AI.
 *
 * `scanId`: on a stored result the chosen amount can be logged in one tap. `children`: the other
 * next steps (better options, Save), shown in the same row as that button.
 */
export function DayFitCard({
  ctx,
  poor = false,
  caution = false,
  scanId,
  logged = false,
  children,
}: {
  ctx: DayContext;
  poor?: boolean;
  caution?: boolean;
  scanId?: string;
  /** This result is already in the food log: the verdict is then about having one more. */
  logged?: boolean;
  children?: React.ReactNode;
}) {
  const uid = useId();
  const router = useRouter();
  const [picked, setPicked] = useState(ctx.choices.initial);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const choice = ctx.choices.choices[picked] ?? ctx.choices.choices[0]!;
  const fit = dayFit(ctx.per100, choice, ctx.targets, ctx.eaten, { who: ctx.who ?? undefined, poor, caution, missing: ctx.missing });
  if (!fit) return null;
  const drink = ctx.kind === "drink";
  const bars = fit.bars.slice(0, BARS);

  async function log() {
    if (!scanId || pending) return;
    setPending(true);
    setStatus(null);
    const res = await sendLog({ clientId: newClientId(), scanId, quantity: Math.round(choice.amount * 1000) / 1000, ...(ctx.personId ? { personId: ctx.personId } : {}) });
    setPending(false);
    if (res.status === "error") {
      setStatus({ ok: false, text: res.error === "rate_limited" ? "Too many changes. Please wait a few minutes and try again." : "Couldn't log that. Please try again." });
      return;
    }
    setStatus({
      ok: true,
      text:
        res.status === "queued"
          ? "Saved on this phone. It will be added when you're back online."
          : `Logged ${choice.phrase.toLowerCase()}${ctx.who ? ` for ${ctx.who}` : ""}. The bars below now count it.`,
    });
    if (res.status === "sent") router.refresh();
  }

  return (
    <>
      <section className={`${s.status} ${s[caution && fit.verdict === "good" ? "warn" : TONE[fit.verdict]]}`} aria-labelledby={`${uid}-h`}>
        <div>
          <p className={s.statusKicker}>{ctx.who ? `For ${ctx.who}, today` : "For you, today"}</p>
          <h2 id={`${uid}-h`} className={s.statusLabel} aria-live="polite">
            {fit.headline}
          </h2>
        </div>
        {/* Once logged, today's totals count it, so the verdict is about another portion. Said, or
            "Fine today" turning into "Too much salt" right after logging reads as a mistake. */}
        {logged && (
          <p className={s.note} role="note">
            {ctx.who ? `Already logged for ${ctx.who}.` : "You've already logged this."} This now shows what one more portion would add.
          </p>
        )}
        <p className={r.lede}>{fit.because}</p>
        <fieldset className={r.portions}>
          <legend>{ctx.who ? `How much will ${ctx.who} ${drink ? "have" : "eat"}?` : drink ? "How much will you have?" : "How much will you eat?"}</legend>
          <div className={r.segments}>
            {ctx.choices.choices.map((c, i) => (
              <label key={c.label} className={r.segment}>
                <input type="radio" name={`${uid}-portion`} checked={i === picked} onChange={() => setPicked(i)} />
                {c.label}
              </label>
            ))}
          </div>
          {ctx.choices.note && <p className={s.note}>{ctx.choices.note}</p>}
        </fieldset>
      </section>

      {(scanId || children) && (
        <div className={r.nextStep}>
          {scanId && (
            <button type="button" className={s.btn} onClick={() => void log()} disabled={pending}>
              {pending ? "Logging…" : `Log ${choice.phrase.toLowerCase()}${logged ? " more" : ""}${ctx.who ? ` for ${ctx.who}` : ""}`}
            </button>
          )}
          {children}
        </div>
      )}
      {status && (
        <p role={status.ok ? "status" : "alert"} className={status.ok ? f.success : f.error}>
          {status.text}
        </p>
      )}

      <section className={s.card} aria-labelledby={`${uid}-day`}>
        <h2 id={`${uid}-day`} className={s.cardTitle}>
          {ctx.who ? `${ctx.who}'s day with this portion` : "Your day with this portion"}
        </h2>
        <p className={r.dayLegend} aria-hidden="true">
          <span>
            <i className={r.dayEaten} /> Logged today
          </span>
          <span>
            <i className={r.dayAdd} /> This portion
          </span>
        </p>
        <ul className={r.dayBars}>
          {bars.map((b) => (
            <li key={b.nutrient}>
              <p className={r.dayHead}>
                <strong>{b.name}</strong>
                <span>{b.value}</span>
              </p>
              {/* An SVG, sized by attributes: inline styles are blocked by the page's CSP. */}
              <svg className={r.dayTrack} viewBox="0 0 100 12" preserveAspectRatio="none" role="img" aria-label={`${b.name}: ${b.value}. ${b.note}.`}>
                <rect className={r.dayEaten} x={0} y={0} width={b.eatenPct} height={12} />
                <rect className={r.dayAdd} x={b.eatenPct} y={0} width={b.addPct} height={12} />
              </svg>
              <p className={b.over ? r.dayOver : s.note}>{b.note}</p>
            </li>
          ))}
        </ul>
        <p className={s.note}>
          {ctx.targets.list.some((t) => t.personal) ? `The limits come from ${ctx.who ? `${ctx.who}'s` : "your"} profile.` : "These are general limits for an adult."}{" "}
          {fit.lowerBound ? "Some of what was logged has values missing on its label, so the real totals are higher. " : ""}
          The log only holds packaged foods {ctx.who ? `logged for ${ctx.who}` : "you logged"}, so other meals add to these totals.
        </p>
      </section>
    </>
  );
}
