"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { ALLERGENS, avoidWordMeanings, CONDITION_GROUPS, INTOLERANCES, type AvoidWordReading, type HealthNeeds } from "@nutrilens/rules";
import { CONDITION_GROUP_TITLE, CONDITION_LABEL, SENSITIVITY_LABEL } from "@/lib/messages";
import f from "./forms.module.css";
import s from "./ui.module.css";

/**
 * Water isn't a food allergen: aquagenic urticaria is a skin reaction. It is kept for people who
 * chose it, in its own "Other" group with an explanation (fix plan P3-18).
 */
const FOOD_ALLERGENS = ALLERGENS.filter((a) => a !== "water");

type Status = "idle" | "saving" | "saved" | "error";

const wordsOf = (text: string) => text.split(",").map((w) => w.trim()).filter(Boolean);

/** A suggestion about one typed avoid word that the person can take or leave. */
type Suggestion = Exclude<AvoidWordReading, { kind: "understood" } | { kind: "unknown" }>;

/**
 * Health-needs editor with autosave (F4). Saving requires active consent (server-enforced).
 * `asksAi`: a word interpreter is configured, so a word NutriLens doesn't know is sent to it
 * (the word alone) and the field says so.
 */
export function NeedsEditor({
  initial,
  asksAi = false,
  finish,
}: {
  initial: HealthNeeds;
  asksAi?: boolean;
  /**
   * Onboarding: a Finish button that sends the ticks with it, so they are saved even if an
   * autosave was still on its way (fix plan P4-06: Home said no health needs were added).
   */
  finish?: { action: string; label: string };
}) {
  const [conditions, setConditions] = useState<string[]>([...initial.conditions]);
  const [sens, setSens] = useState<string[]>([...initial.sensitivities]);
  const [custom, setCustom] = useState((initial.customAvoid ?? []).join(", "));
  const meanings = avoidWordMeanings(wordsOf(custom));
  const [status, setStatus] = useState<Status>("idle");
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const seq = useRef(0);
  const readSeq = useRef(0);

  /** Asks what the typed words mean. Suggestions only: nothing changes until one is chosen. */
  async function readWords(text: string) {
    const n = ++readSeq.current;
    const words = wordsOf(text);
    if (!words.length) return setSuggestions([]);
    try {
      const r = await fetch("/api/me/avoid-words", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ words }) });
      if (!r.ok || n !== readSeq.current) return;
      const data = (await r.json()) as { readings?: AvoidWordReading[] };
      setSuggestions((data.readings ?? []).filter((x): x is Suggestion => x.kind !== "understood" && x.kind !== "unknown"));
    } catch {
      // No suggestions is fine: the words are still saved and matched as before.
    }
  }

  /** Takes a suggestion: the word is replaced, or its tick box is ticked and the word removed. */
  function take(sug: Suggestion) {
    const rest = wordsOf(custom).filter((w) => w !== sug.word);
    const nextConditions = sug.kind === "condition" && !conditions.includes(sug.condition) ? [...conditions, sug.condition] : conditions;
    const nextSens = sug.kind === "member" && !sens.includes(sug.sensitivity) ? [...sens, sug.sensitivity] : sens;
    const nextText = (sug.kind === "replace" ? wordsOf(custom).map((w) => (w === sug.word ? sug.suggest : w)) : rest).join(", ");
    setConditions(nextConditions);
    setSens(nextSens);
    setCustom(nextText);
    setSuggestions((all) => all.filter((x) => x.word !== sug.word));
    void save({ conditions: nextConditions, sensitivities: nextSens, customText: nextText });
  }

  async function save(next: { conditions: string[]; sensitivities: string[]; customText: string }) {
    const n = ++seq.current;
    setStatus("saving");
    const customAvoid = wordsOf(next.customText);
    try {
      const r = await fetch("/api/me/needs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conditions: next.conditions, sensitivities: next.sensitivities, customAvoid }),
      });
      if (n === seq.current) setStatus(r.ok ? "saved" : "error");
    } catch {
      if (n === seq.current) setStatus("error");
    }
  }

  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  return (
    <div className={f.form}>
      {(Object.keys(CONDITION_GROUPS) as (keyof typeof CONDITION_GROUPS)[]).map((group) => (
        <fieldset key={group} className={f.fieldset}>
          <legend className={f.legend}>{CONDITION_GROUP_TITLE[group]}</legend>
          {CONDITION_GROUPS[group].map((c) => (
            <label key={c} className={f.check}>
              <input
                type="checkbox"
                name="condition"
                value={c}
                checked={conditions.includes(c)}
                onChange={() => {
                  const next = toggle(conditions, c);
                  setConditions(next);
                  void save({ conditions: next, sensitivities: sens, customText: custom });
                }}
              />
              <span className={f.checkText}>
                {CONDITION_LABEL[c]?.label}
                <span className={f.checkDesc}>
                  {CONDITION_LABEL[c]?.desc}. {/* What is and isn't checked, and why (fix plan P3-19). */}
                  <Link href={`/rules/${c}`}>What&apos;s checked</Link>
                </span>
              </span>
            </label>
          ))}
        </fieldset>
      ))}

      <fieldset className={f.fieldset}>
        <legend className={f.legend}>Allergies</legend>
        {FOOD_ALLERGENS.map((a) => (
          <label key={a} className={f.check}>
            <input
              type="checkbox"
              name="allergy"
              value={a}
              checked={sens.includes(a)}
              onChange={() => {
                const next = toggle(sens, a);
                setSens(next);
                void save({ conditions, sensitivities: next, customText: custom });
              }}
            />
            <span className={f.checkText}>{SENSITIVITY_LABEL[a]}</span>
          </label>
        ))}
      </fieldset>

      <fieldset className={f.fieldset}>
        <legend className={f.legend}>Intolerances</legend>
        {INTOLERANCES.map((i) => (
          <label key={i} className={f.check}>
            <input
              type="checkbox"
              name="intolerance"
              value={i}
              checked={sens.includes(i)}
              onChange={() => {
                const next = toggle(sens, i);
                setSens(next);
                void save({ conditions, sensitivities: next, customText: custom });
              }}
            />
            <span className={f.checkText}>{SENSITIVITY_LABEL[i]}</span>
          </label>
        ))}
      </fieldset>

      <fieldset className={f.fieldset}>
        <legend className={f.legend}>Other</legend>
        <label className={f.check}>
          <input
            type="checkbox"
            name="other"
            value="water"
            checked={sens.includes("water")}
            onChange={() => {
              const next = toggle(sens, "water");
              setSens(next);
              void save({ conditions, sensitivities: next, customText: custom });
            }}
          />
          <span className={f.checkText}>
            {SENSITIVITY_LABEL.water}
            <span className={f.checkDesc}>
              Not a food allergy: a rare skin reaction to water. If ticked, NutriLens won&apos;t recommend bottled or sachet water to
              you; other products are checked as usual.
            </span>
          </span>
        </label>
      </fieldset>

      <label className={f.field}>
        Anything else to avoid?
        <span className={f.hint}>
          Words separated by commas, e.g. “mustard, celery”. Treated like an allergy.
          {asksAi ? " A word NutriLens doesn't know is sent, on its own with nothing about you, to an AI service to work out what it means." : ""}
        </span>
        <input
          className={f.input}
          name="customAvoid"
          maxLength={400}
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          onFocus={() => void readWords(custom)}
          onBlur={() => {
            void save({ conditions, sensitivities: sens, customText: custom });
            void readWords(custom);
          }}
        />
      </label>
      {/* Say how a word is read, so nobody is surprised by what it rules out (rules 2026.11.9). */}
      {meanings.length > 0 && (
        <ul className={f.hint}>
          {meanings.map((m) => (
            <li key={m.word}>
              “{m.word}” is checked as {m.checkedAs.join(" and ")}, under every name it goes by.
            </li>
          ))}
        </ul>
      )}

      {suggestions.length > 0 && (
        <ul className={f.hint} aria-label="Suggestions for your words">
          {suggestions.map((x) => (
            <li key={x.word}>
              {x.kind === "replace" && x.why === "spelling" && <>Did you mean “{x.suggest}”? “{x.word}” is only found when a label spells it that way. </>}
              {x.kind === "replace" && x.why === "meaning" && (
                <>
                  “{x.word}” is “{x.suggest}” on labels{x.checkedAs.length ? `, checked as ${x.checkedAs.join(" and ")}` : ""}.{" "}
                </>
              )}
              {x.kind === "replace" && x.why === "kind" && <>“{x.word}” is a kind of {x.checkedAs.join(" and ") || x.suggest}. It is only found when a label uses that word. </>}
              {x.kind === "member" && <>“{x.word}” is found as written. It is one of the {x.label} foods; to avoid them all, tick that box. </>}
              {x.kind === "condition" && <>“{x.word}” is a health condition, not an ingredient a label lists. Tick it above so products are rated for it. </>}
              {x.kind === "unclear" && <>NutriLens can’t check “{x.word}” against a label. It is only found if a label prints that word.</>}
              {x.kind !== "unclear" && (
                <button type="button" className={f.suggest} onClick={() => take(x)}>
                  {x.kind === "replace" ? (x.why === "kind" ? `Avoid all ${x.suggest}` : `Use “${x.suggest}”`) : x.kind === "member" ? `Tick ${SENSITIVITY_LABEL[x.sensitivity] ?? x.label}` : `Tick ${CONDITION_LABEL[x.condition]?.label ?? x.label}`}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <p className={f.status} role="status" aria-live="polite">
        {status === "saving" ? "Saving…" : status === "saved" ? "Saved" : status === "error" ? "Couldn't save. Check your connection and try again." : ""}
      </p>

      {finish && (
        <form method="post" action={finish.action}>
          <input type="hidden" name="needs" value={JSON.stringify({ conditions, sensitivities: sens, customAvoid: wordsOf(custom) })} />
          <button className={s.btn} type="submit">
            {finish.label}
          </button>
        </form>
      )}
    </div>
  );
}
