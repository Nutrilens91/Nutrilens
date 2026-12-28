"use client";

import { createContext, useContext, useId, useState } from "react";
import { useRouter } from "next/navigation";
import { dayFit, type DayFit, type DayVerdict } from "@nutrilens/rules";
import { newClientId, sendLog } from "@/lib/log-queue";
import type { DayContext } from "@/server/personal-context";
import f from "./forms.module.css";
import { ResultRow } from "./result-row";
import r from "./result.module.css";
import s from "./ui.module.css";

const TONE: Record<DayVerdict, "good" | "warn" | "bad"> = { good: "good", tight: "warn", over: "bad" };
/** How many limits the day card shows: the ones this product uses most of. */
const BARS = 3;

interface DayState {
  ctx: DayContext;
  picked: number;
  pick: (i: number) => void;
  fit: DayFit;
  caution: boolean;
  logged: boolean;
}

const Day = createContext<DayState | null>(null);

/**
 * "For you, today" (personal nutrition AI plan, 2026-12-23): the verdict for the amount the
 * person is about to eat, against their daily limits and what they have logged today. Choosing
 * another amount changes the verdict, the sentence and the bars at once: all of it is the rules
 * engine's dayFit(), run here on the numbers the server sent. Nothing in it is written by AI.
 *
 * The provider holds the chosen amount, so the verdict (DayVerdictCard) and the day's bars
 * (DayBarsRow) can sit in different places on the page and always agree.
 */
export function DayFitProvider({
  ctx,
  poor = false,
  caution = false,
  logged = false,
  children,
}: {
  ctx: DayContext;
  poor?: boolean;
  caution?: boolean;
  /** This result is already in the food log: the verdict is then about having one more. */
  logged?: boolean;
  children: React.ReactNode;
}) {
  const [picked, pick] = useState(ctx.choices.initial);
  const choice = ctx.choices.choices[picked] ?? ctx.choices.choices[0]!;
  const fit = dayFit(ctx.per100, choice, ctx.targets, ctx.eaten, { who: ctx.who ?? undefined, poor, caution, missing: ctx.missing });
  return <Day.Provider value={fit && { ctx, picked, pick, fit, caution, logged }}>{children}</Day.Provider>;
}

/**
 * The verdict for the chosen amount. `score`: the product's own rating, beside it. `children`: the
 * reasons, under the sentence. `scanId`: on a stored result the chosen amount can be logged in one
 * tap; `steps`: the other next steps, in the same row. `foot`: the small print that ends the card.
 */
export function DayVerdictCard({ scanId, score, steps, foot, children }: { scanId?: string; score?: React.ReactNode; steps?: React.ReactNode; foot?: React.ReactNode; children?: React.ReactNode }) {
  const uid = useId();
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const day = useContext(Day);
  if (!day) return null;
  const { ctx, picked, pick, fit, caution, logged } = day;
  const choice = ctx.choices.choices[picked] ?? ctx.choices.choices[0]!;
  const drink = ctx.kind === "drink";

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
          : `Logged ${choice.phrase.toLowerCase()}${ctx.who ? ` for ${ctx.who}` : ""}. The day's totals now count it.`,
    });
    if (res.status === "sent") router.refresh();
  }

  return (
    <section className={`${s.status} ${s[caution && fit.verdict === "good" ? "warn" : TONE[fit.verdict]]}`} aria-labelledby={`${uid}-h`}>
      <div className={s.statusHead}>
        <div>
          <p className={s.statusKicker}>{ctx.who ? `For ${ctx.who}, today` : "For you, today"}</p>
          <h2 id={`${uid}-h`} className={`${s.statusLabel} ${r.dayHeadline}`} aria-live="polite">
            {fit.headline}
          </h2>
        </div>
        {score}
      </div>
      {/* Once logged, today's totals count it, so the verdict is about another portion. Said, or
          "Fine today" turning into "Too much salt" right after logging reads as a mistake. */}
      {logged && (
        <p className={s.note} role="note">
          {ctx.who ? `Already logged for ${ctx.who}.` : "You've already logged this."} This now shows what one more portion would add.
        </p>
      )}
      <p className={r.lede}>{fit.because}</p>
      {children}
      <fieldset className={r.portions}>
        <legend>{ctx.who ? `How much will ${ctx.who} ${drink ? "have" : "eat"}?` : drink ? "How much will you have?" : "How much will you eat?"}</legend>
        <div className={r.segments}>
          {ctx.choices.choices.map((c, i) => (
            <label key={c.label} className={r.segment}>
              <input type="radio" name={`${uid}-portion`} checked={i === picked} onChange={() => pick(i)} />
              {c.label}
            </label>
          ))}
        </div>
        {ctx.choices.note && <p className={s.note}>{ctx.choices.note}</p>}
      </fieldset>
      {(scanId || steps) && (
        <div className={r.nextStep}>
          {scanId && (
            <button type="button" className={s.btn} onClick={() => void log()} disabled={pending}>
              {pending ? "Logging…" : `Log ${choice.phrase.toLowerCase()}${logged ? " more" : ""}${ctx.who ? ` for ${ctx.who}` : ""}`}
            </button>
          )}
          {steps}
        </div>
      )}
      {status && (
        <p role={status.ok ? "status" : "alert"} className={status.ok ? f.success : f.error}>
          {status.text}
        </p>
      )}
      {foot}
    </section>
  );
}

function DayBars({ day: { ctx, fit } }: { day: DayState }) {
  return (
    <>
      <p className={r.dayLegend} aria-hidden="true">
        <span>
          <i className={r.dayEaten} /> Logged today
        </span>
        <span>
          <i className={r.dayAdd} /> This portion
        </span>
      </p>
      <ul className={r.dayBars}>
        {fit.bars.slice(0, BARS).map((b) => (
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
    </>
  );
}

const barsTitle = (ctx: DayContext) => (ctx.who ? `${ctx.who}'s day with this portion` : "Your day with this portion");

/** The day's bars as a row of the result page: the limit the verdict is about is in view while it is closed. */
export function DayBarsRow() {
  const day = useContext(Day);
  if (!day) return null;
  const bar = day.fit.bars.find((b) => b.nutrient === day.fit.driver) ?? day.fit.bars[0]!;
  return (
    <ResultRow title={barsTitle(day.ctx)} fact={`${bar.name} ${bar.value}${bar.over ? ", over the limit" : ""}`} alert={bar.over}>
      <DayBars day={day} />
    </ResultRow>
  );
}

function DayBarsCard() {
  const uid = useId();
  const day = useContext(Day);
  if (!day) return null;
  return (
    <section className={s.card} aria-labelledby={uid}>
      <h2 id={uid} className={s.cardTitle}>
        {barsTitle(day.ctx)}
      </h2>
      <DayBars day={day} />
    </section>
  );
}

/** Verdict and bars together, for a check that isn't stored (/scan/label/check). */
export function DayFitCard({ ctx, poor, caution }: { ctx: DayContext; poor?: boolean; caution?: boolean }) {
  return (
    <DayFitProvider ctx={ctx} poor={poor} caution={caution}>
      <DayVerdictCard />
      <DayBarsCard />
    </DayFitProvider>
  );
}
