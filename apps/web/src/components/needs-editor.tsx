"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { ALLERGENS, avoidWordMeanings, CONDITION_GROUPS, INTOLERANCES, type AvoidWordReading, type HealthNeeds } from "@nutrilens/rules";
import { CONDITION_GROUP_TITLE, CONDITION_LABEL, SENSITIVITY_LABEL } from "@/lib/messages";
import { isDiabetesCondition, labelMatches, oneDiabetes, withDiabetes } from "@/lib/needs-view";
import { DIABETES_CONDITIONS } from "@/server/validate";
import f from "./forms.module.css";
import s from "./ui.module.css";

/**
 * Water isn't a food allergen: aquagenic urticaria is a skin reaction. It is kept for people who
 * chose it, in its own "Other" group with an explanation (fix plan P3-18).
 */
const FOOD_ALLERGENS = ALLERGENS.filter((a) => a !== "water");

type Status = "idle" | "saving" | "saved" | "error" | "conflict";

const wordsOf = (text: string) => text.split(",").map((w) => w.trim()).filter(Boolean);

/** A suggestion about one typed avoid word that the person can take or leave. */
type Suggestion = Exclude<AvoidWordReading, { kind: "understood" } | { kind: "unknown" }>;

/** The onboarding steps (UX audit 2026-11-28: one page of 40+ boxes was too much at once). */
const STEPS = [
  { key: "health", title: CONDITION_GROUP_TITLE.health },
  { key: "life_stage", title: CONDITION_GROUP_TITLE.life_stage },
  { key: "diet", title: CONDITION_GROUP_TITLE.diet },
  { key: "allergies", title: "Allergies and intolerances" },
] as const;
type StepKey = (typeof STEPS)[number]["key"];

const subscribeNothing = () => () => {};
const conditionLabel = (c: string) => CONDITION_LABEL[c]?.label ?? c;
const diabetesName = (c: string) => conditionLabel(c);

/**
 * Health-needs editor with autosave (F4). Saving requires active consent (server-enforced).
 * `asksAi`: a word interpreter is configured, so a word NutriLens doesn't know is sent to it
 * (the word alone) and the field says so.
 *
 * Every box is named by its visible label (aria-labelledby), not its value. Type 1, type 2 and
 * prediabetes are radios with "None of these", so only one can be chosen, with or without
 * JavaScript. A search box (after loading) filters the options by their visible label.
 */
export function NeedsEditor({
  initial,
  asksAi = false,
  finish,
  stepped = false,
  personId,
}: {
  /** One of the people the account shops for: their needs are saved, not the account holder's. */
  personId?: string;
  initial: HealthNeeds;
  asksAi?: boolean;
  /**
   * Onboarding: the editor is a form, and Finish sends the ticks with it, so they are saved even
   * if an autosave was still on its way (fix plan P4-06: Home said no health needs were added).
   * Without JavaScript the boxes themselves are sent.
   */
  finish?: { action: string; label: string };
  /** Onboarding: one group per step (after loading; without JavaScript every group shows). */
  stepped?: boolean;
}) {
  const uid = useId();
  const [start] = useState(() => oneDiabetes(initial.conditions));
  const [conditions, setConditions] = useState<string[]>(start.conditions);
  const [sens, setSens] = useState<string[]>([...initial.sensitivities]);
  const [custom, setCustom] = useState((initial.customAvoid ?? []).join(", "));
  const meanings = avoidWordMeanings(wordsOf(custom));
  const [status, setStatus] = useState<Status>("idle");
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  // The step layout and search box need JavaScript; until it runs (and in the server HTML) every group shows.
  const mounted = useSyncExternalStore(subscribeNothing, () => true, () => false);
  const [step, setStep] = useState(0);
  const [query, setQuery] = useState("");
  const [diabetesNote, setDiabetesNote] = useState(
    start.dropped.length && start.kept
      ? `You had more than one diabetes option saved. Only one can apply, so “${diabetesName(start.kept)}” is selected: change it if that's wrong.`
      : "",
  );
  const seq = useRef(0);
  const readSeq = useRef(0);
  const headings = useRef<(HTMLHeadingElement | null)[]>([]);
  const moved = useRef(false);

  useEffect(() => {
    if (moved.current) headings.current[step]?.focus();
  }, [step]);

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
    const nextConditions =
      sug.kind === "condition" && !conditions.includes(sug.condition)
        ? isDiabetesCondition(sug.condition)
          ? withDiabetes(conditions, sug.condition)
          : [...conditions, sug.condition]
        : conditions;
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
        body: JSON.stringify({ conditions: next.conditions, sensitivities: next.sensitivities, customAvoid, ...(personId ? { personId } : {}) }),
      });
      let error = "";
      if (!r.ok) error = ((await r.json().catch(() => ({}))) as { error?: string }).error ?? "";
      if (n === seq.current) setStatus(r.ok ? "saved" : error === "conflict" ? "conflict" : "error");
    } catch {
      if (n === seq.current) setStatus("error");
    }
  }

  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const diabetes = conditions.find(isDiabetesCondition) ?? "";
  function chooseDiabetes(choice: string) {
    const before = diabetes;
    const next = withDiabetes(conditions, choice);
    setConditions(next);
    setDiabetesNote(
      before && choice && before !== choice
        ? `“${diabetesName(before)}” was cleared: only one of these can be chosen.`
        : before && !choice
          ? `“${diabetesName(before)}” was cleared.`
          : "",
    );
    void save({ conditions: next, sensitivities: sens, customText: custom });
  }

  // ---- search and steps
  const q = mounted ? query.trim() : "";
  const searching = q !== "";
  const showStepUi = stepped && mounted && !searching;
  const stepHidden = (k: StepKey) => showStepUi && STEPS[step]!.key !== k;
  const shown = (label: string) => labelMatches(label, q);

  const ids = (value: string) => {
    const id = `${uid}-${value}`;
    return { id, nameId: `${id}-name`, descId: `${id}-desc` };
  };

  /** Hidden by class: the "hidden" attribute loses to the display set by these classes. */
  const cx = (base: string | undefined, hide: boolean) => (hide ? `${base ?? ""} ${f.gone ?? ""}` : (base ?? ""));

  /** A tick box was changed: conditions for "condition", sensitivities for the rest. */
  function pickBox(name: string, value: string) {
    if (name === "condition") {
      const next = toggle(conditions, value);
      setConditions(next);
      void save({ conditions: next, sensitivities: sens, customText: custom });
    } else {
      const next = toggle(sens, value);
      setSens(next);
      void save({ conditions, sensitivities: next, customText: custom });
    }
  }

  /**
   * One tick box, named by its visible label only; the description is its description.
   * A plain function, not a component: a component defined in here would be a new type on
   * every render, and React would rebuild the box (losing focus) on each tick.
   */
  function box({ name, value, label, checked, desc }: { name: string; value: string; label: string; checked: boolean; desc?: React.ReactNode }) {
    const x = ids(`${name}-${value}`);
    const onChange = () => pickBox(name, value);
    return (
      <label key={`${name}-${value}`} className={cx(f.check, !shown(label))} htmlFor={x.id}>
        <input
          id={x.id}
          type="checkbox"
          name={name}
          value={value}
          checked={checked}
          onChange={onChange}
          aria-labelledby={x.nameId}
          aria-describedby={desc ? x.descId : undefined}
        />
        <span className={f.checkText}>
          <span id={x.nameId}>{label}</span>
          {desc && (
            <span className={f.checkDesc} id={x.descId}>
              {desc}
            </span>
          )}
        </span>
      </label>
    );
  }

  const conditionDesc = (c: string) => (
    <>
      {CONDITION_LABEL[c]?.desc}. {/* What is and isn't checked, and why (fix plan P3-19). */}
      <Link href={`/rules/${c}`}>What&apos;s checked</Link>
    </>
  );

  function conditionBoxes(list: readonly string[]) {
    return list
      .filter((c) => !isDiabetesCondition(c))
      .map((c) =>
        box({
          name: "condition",
          value: c,
          label: conditionLabel(c),
          checked: conditions.includes(c),
          desc: conditionDesc(c),
        }),
      );
  }

  function diabetesRadios() {
    const groupId = `${uid}-diabetes`;
    const matching = DIABETES_CONDITIONS.filter((c) => shown(conditionLabel(c)) || shown("diabetes"));
    const radio = (value: string, label: string, desc?: React.ReactNode) => {
      const x = ids(`diabetes-${value || "none"}`);
      // "None of these" is hidden while searching; it stays in the form so the choice is kept.
      const hide = searching && (!value || !matching.includes(value as (typeof DIABETES_CONDITIONS)[number]));
      return (
        <label key={value || "none"} className={cx(f.check, hide)} htmlFor={x.id}>
          <input
            id={x.id}
            type="radio"
            name="diabetes"
            value={value}
            checked={diabetes === value}
            onChange={() => chooseDiabetes(value)}
            aria-labelledby={x.nameId}
            aria-describedby={desc ? x.descId : undefined}
          />
          <span className={f.checkText}>
            <span id={x.nameId}>{label}</span>
            {desc && (
              <span className={f.checkDesc} id={x.descId}>
                {desc}
              </span>
            )}
          </span>
        </label>
      );
    };
    return (
      <fieldset className={cx(f.fieldset, searching && !matching.length)} aria-describedby={`${groupId}-hint`}>
        <legend className={f.legend}>Diabetes</legend>
        <p className={f.hint} id={`${groupId}-hint`}>
          Choose one. Type 1, type 2 and prediabetes can&apos;t all apply at once, so picking one clears the others.
        </p>
        {radio("", "None of these")}
        {DIABETES_CONDITIONS.map((c) => radio(c, conditionLabel(c), conditionDesc(c)))}
        <p className={f.hint} aria-live="polite">
          {diabetesNote}
        </p>
      </fieldset>
    );
  }

  // Which sections have anything matching the search (a section with nothing to show is hidden).
  const anyCondition = (list: readonly string[]) => list.some((c) => shown(conditionLabel(c))) || (list.some(isDiabetesCondition) && shown("diabetes"));
  const allergyMatches = FOOD_ALLERGENS.some((a) => shown(SENSITIVITY_LABEL[a] ?? a));
  const intoleranceMatches = INTOLERANCES.some((i) => shown(SENSITIVITY_LABEL[i] ?? i));
  const waterMatches = shown(SENSITIVITY_LABEL.water ?? "water");
  const nothingMatches =
    searching && !anyCondition(CONDITION_GROUPS.health) && !anyCondition(CONDITION_GROUPS.life_stage) && !anyCondition(CONDITION_GROUPS.diet) && !allergyMatches && !intoleranceMatches && !waterMatches;

  const tickedIn = (k: StepKey) =>
    k === "allergies" ? sens.length + wordsOf(custom).length : conditions.filter((c) => (CONDITION_GROUPS[k] as readonly string[]).includes(c)).length;

  function go(to: number) {
    moved.current = true;
    setStep(Math.max(0, Math.min(STEPS.length - 1, to)));
  }

  // Onboarding: the page's h1 is above, so h2; the profile card already has an h2.
  const Heading = finish ? "h2" : "h3";
  const sectionHead = (i: number) => (
    <Heading
      className={s.cardTitle}
      id={`${uid}-step-${i}`}
      tabIndex={-1}
      ref={(el) => {
        headings.current[i] = el;
      }}
    >
      {showStepUi ? `Step ${i + 1} of ${STEPS.length}: ${STEPS[i]!.title}` : STEPS[i]!.title}
    </Heading>
  );

  const body = (
    <>
      {mounted && (
        <div className={f.field}>
          <label htmlFor={`${uid}-search`}>Search the list</label>
          <span className={f.hint} id={`${uid}-search-hint`}>
            Type part of a name, e.g. “peanut” or “pressure”. Nothing you ticked is lost while you search.
          </span>
          <input
            id={`${uid}-search`}
            className={f.input}
            type="search"
            value={query}
            maxLength={60}
            autoComplete="off"
            aria-describedby={`${uid}-search-hint`}
            onChange={(e) => setQuery(e.target.value)}
            // Enter in the search box must not send the form (Finish).
            onKeyDown={(e) => {
              if (e.key === "Enter") e.preventDefault();
            }}
          />
        </div>
      )}
      {nothingMatches && (
        <p className={f.hint} role="status">
          Nothing in the list matches “{q}”. You can add it under “Anything else to avoid?” in {STEPS[3].title}.
        </p>
      )}

      {showStepUi && (
        <nav aria-label="Steps">
          <ol className={f.stepList}>
            {STEPS.map((st, i) => {
              const n = tickedIn(st.key);
              return (
                <li key={st.key}>
                  <button type="button" className={i === step ? f.stepButtonCurrent : f.stepButton} aria-current={i === step ? "step" : undefined} onClick={() => go(i)}>
                    {i + 1}. {st.title}
                    {n > 0 ? ` (${n} ticked)` : ""}
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>
      )}

      {(["health", "life_stage", "diet"] as const).map((group) => {
        const i = STEPS.findIndex((x) => x.key === group);
        return (
          <section key={group} className={cx(f.stepSection, stepHidden(group) || (searching && !anyCondition(CONDITION_GROUPS[group])))} aria-labelledby={`${uid}-step-${i}`}>
            {sectionHead(i)}
            <fieldset className={f.fieldset}>
              <legend className="visually-hidden">{CONDITION_GROUP_TITLE[group]}</legend>
              {group === "health" ? (
                <>
                  {conditionBoxes(CONDITION_GROUPS.health.slice(0, CONDITION_GROUPS.health.indexOf("diabetes")))}
                  {diabetesRadios()}
                  {conditionBoxes(CONDITION_GROUPS.health.slice(CONDITION_GROUPS.health.indexOf("diabetes")))}
                </>
              ) : (
                conditionBoxes(CONDITION_GROUPS[group])
              )}
            </fieldset>
          </section>
        );
      })}

      <section className={cx(f.stepSection, stepHidden("allergies") || (searching && !allergyMatches && !intoleranceMatches && !waterMatches))} aria-labelledby={`${uid}-step-3`}>
        {sectionHead(3)}
        <fieldset className={cx(f.fieldset, searching && !allergyMatches)}>
          <legend className={f.legend}>Allergies</legend>
          {FOOD_ALLERGENS.map((a) =>
            box({
              name: "allergy",
              value: a,
              label: SENSITIVITY_LABEL[a] ?? a,
              checked: sens.includes(a),
            }),
          )}
        </fieldset>

        <fieldset className={cx(f.fieldset, searching && !intoleranceMatches)}>
          <legend className={f.legend}>Intolerances</legend>
          {INTOLERANCES.map((i) =>
            box({
              name: "intolerance",
              value: i,
              label: SENSITIVITY_LABEL[i] ?? i,
              checked: sens.includes(i),
            }),
          )}
        </fieldset>

        <fieldset className={cx(f.fieldset, searching && !waterMatches)}>
          <legend className={f.legend}>Other</legend>
          {box({
            name: "other",
            value: "water",
            label: SENSITIVITY_LABEL.water ?? "water",
            checked: sens.includes("water"),
            desc: (
              <>
                Not a food allergy: a rare skin reaction to water. If ticked, NutriLens won&apos;t recommend bottled or sachet water to you;
                other products are checked as usual.
              </>
            ),
          })}
        </fieldset>

        <div className={cx(f.field, searching)}>
          <label htmlFor={`${uid}-custom`}>Anything else to avoid?</label>
          <span className={f.hint} id={`${uid}-custom-hint`}>
            Words separated by commas, e.g. “mustard, celery”. Treated like an allergy.
            {asksAi ? " A word NutriLens doesn't know is sent, on its own with nothing about you, to an AI service to work out what it means." : ""}
          </span>
          <input
            id={`${uid}-custom`}
            className={f.input}
            name="customAvoid"
            maxLength={400}
            value={custom}
            aria-describedby={`${uid}-custom-hint`}
            onChange={(e) => setCustom(e.target.value)}
            onFocus={() => void readWords(custom)}
            onBlur={() => {
              void save({ conditions, sensitivities: sens, customText: custom });
              void readWords(custom);
            }}
          />
        </div>
        {/* Say how a word is read, so nobody is surprised by what it rules out (rules 2026.11.9). */}
        {meanings.length > 0 && !searching && (
          <ul className={f.hint}>
            {meanings.map((m) => (
              <li key={m.word}>
                “{m.word}” is checked as {m.checkedAs.join(" and ")}, under every name it goes by.
              </li>
            ))}
          </ul>
        )}

        {suggestions.length > 0 && !searching && (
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
      </section>

      <p className={f.status} role="status" aria-live="polite">
        {status === "saving"
          ? "Saving…"
          : status === "saved"
            ? "Saved"
            : status === "conflict"
              ? "Couldn't save: choose only one of type 1 diabetes, type 2 diabetes or prediabetes."
              : status === "error"
                ? "Couldn't save. Check your connection and try again."
                : ""}
      </p>

      {showStepUi && (
        <div className={f.row}>
          {step > 0 && (
            <button type="button" className={s.btnSecondary} onClick={() => go(step - 1)}>
              Back: {STEPS[step - 1]!.title}
            </button>
          )}
          {step < STEPS.length - 1 && (
            <button type="button" className={s.btn} onClick={() => go(step + 1)}>
              Next: {STEPS[step + 1]!.title}
            </button>
          )}
        </div>
      )}
    </>
  );

  if (!finish) return <div className={f.form}>{body}</div>;

  return (
    <form method="post" action={finish.action} className={f.form}>
      {body}
      {/* Without JavaScript the boxes above are sent as they are; with it, the same ticks as JSON. */}
      <input type="hidden" name="needsForm" value="1" />
      {mounted && <input type="hidden" name="needs" value={JSON.stringify({ conditions, sensitivities: sens, customAvoid: wordsOf(custom) })} />}
      {/* One main button a step (tester feedback 2026-12-23): "Next" until the last group, then
          Finish. Before that, finishing early is the quiet choice, so nobody skips the allergies by
          tapping the red button on the first screen. */}
      {showStepUi && step < STEPS.length - 1 ? (
        <>
          <p className={f.hint}>Nothing else applies? You can stop here: what you ticked is saved.</p>
          <button className={s.btnSecondary} type="submit">
            Skip the rest and finish
          </button>
        </>
      ) : (
        <button className={s.btn} type="submit">
          {finish.label}
        </button>
      )}
    </form>
  );
}
