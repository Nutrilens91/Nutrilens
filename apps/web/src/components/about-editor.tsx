"use client";

import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ABOUT_LIMITS, type AboutYou } from "@nutrilens/rules";
import f from "./forms.module.css";

type Status = "idle" | "saving" | "saved" | "error" | "invalid";

const GOAL_LABEL = { lose: "Lose weight", maintain: "Stay as I am", gain: "Gain weight", muscle: "Build muscle" } as const;
const ACTIVITY_LABEL = { low: "Mostly sitting", moderate: "On my feet", high: "Very active" } as const;
const SEX_LABEL = { female: "Female", male: "Male", "": "Prefer not to say" } as const;

const text = (v: number | undefined) => (typeof v === "number" ? String(v) : "");

/**
 * "About you": age, sex, height, weight, goal and a normal day (personal nutrition AI plan,
 * 2026-12-23). Every part is optional. Saves by itself (to /api/me/about) and then refreshes the
 * page, so the daily limits shown beside it are the new ones.
 *
 * `personId`: one of the people the account shops for. For someone under 18 the limits come from
 * their age, so the goal and activity questions aren't asked.
 */
export function AboutEditor({ initial, personId, name }: { initial: AboutYou; personId?: string; name?: string }) {
  const uid = useId();
  const router = useRouter();
  const [age, setAge] = useState(text(initial.age));
  const [height, setHeight] = useState(text(initial.heightCm));
  const [weight, setWeight] = useState(text(initial.weightKg));
  const [sex, setSex] = useState<string>(initial.sex ?? "");
  const [goal, setGoal] = useState<string>(initial.goal ?? "");
  const [activity, setActivity] = useState<string>(initial.activity ?? "");
  const [status, setStatus] = useState<Status>("idle");
  const seq = useRef(0);
  const your = name ? `${name}'s` : "your";
  const child = age !== "" && Number(age) < 18;
  const minAge = personId ? ABOUT_LIMITS.age[0] : 18;

  async function save(next: Partial<Record<"age" | "heightCm" | "weightKg" | "sex" | "goal" | "activity", string>> = {}) {
    const about = { age, heightCm: height, weightKg: weight, sex, goal, activity, ...next };
    const n = ++seq.current;
    setStatus("saving");
    try {
      const r = await fetch("/api/me/about", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ about, ...(personId ? { personId } : {}) }),
      });
      if (n !== seq.current) return;
      if (r.ok) {
        setStatus("saved");
        router.refresh();
      } else setStatus(r.status === 400 ? "invalid" : "error");
    } catch {
      if (n === seq.current) setStatus("error");
    }
  }

  const number = (id: string, label: string, value: string, set: (v: string) => void, key: "age" | "heightCm" | "weightKg", min: number, max: number, step: string) => (
    <div className={f.field}>
      <label htmlFor={`${uid}-${id}`}>{label}</label>
      <input
        id={`${uid}-${id}`}
        className={f.input}
        type="number"
        inputMode={step === "1" ? "numeric" : "decimal"}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => set(e.target.value)}
        onBlur={(e) => void save({ [key]: e.target.value })}
      />
    </div>
  );

  const pills = (legend: string, group: string, value: string, set: (v: string) => void, key: "sex" | "goal" | "activity", options: Readonly<Record<string, string>>, hint?: string) => (
    <fieldset className={f.fieldset}>
      <legend className={f.legend}>{legend}</legend>
      {hint && <p className={f.hint}>{hint}</p>}
      <div className={f.pills}>
        {Object.entries(options).map(([v, label]) => (
          <label key={v || "none"} className={f.pillChoice}>
            <input
              type="radio"
              name={`${uid}-${group}`}
              value={v}
              checked={value === v}
              onChange={() => {
                set(v);
                void save({ [key]: v });
              }}
            />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );

  return (
    <div className={f.form}>
      <div className={f.pair}>
        {number("age", "Age", age, setAge, "age", minAge, ABOUT_LIMITS.age[1], "1")}
        {number("height", "Height (cm)", height, setHeight, "heightCm", ABOUT_LIMITS.heightCm[0], ABOUT_LIMITS.heightCm[1], "0.1")}
        {number("weight", "Weight (kg)", weight, setWeight, "weightKg", ABOUT_LIMITS.weightKg[0], ABOUT_LIMITS.weightKg[1], "0.1")}
      </div>
      {pills("Sex", "sex", sex, setSex, "sex", SEX_LABEL, `Used to work out the calories ${name ?? "you"} need${name ? "s" : ""} in a day.`)}
      {child ? (
        <p className={f.hint}>For anyone under 18 the daily limits come from their age, so there is no goal to set.</p>
      ) : (
        <>
          {pills(name ? `${name}'s goal` : "Your goal", "goal", goal, setGoal, "goal", GOAL_LABEL)}
          {pills("A normal day", "activity", activity, setActivity, "activity", ACTIVITY_LABEL)}
        </>
      )}
      <p className={f.status} role="status" aria-live="polite">
        {status === "saving"
          ? "Saving…"
          : status === "saved"
            ? `Saved. ${name ? `${name}'s` : "Your"} daily limits are up to date.`
            : status === "invalid"
              ? `Couldn't save: check ${your} age (${minAge} to ${ABOUT_LIMITS.age[1]}), height in cm and weight in kg.`
              : status === "error"
                ? "Couldn't save. Check your connection and try again."
                : ""}
      </p>
    </div>
  );
}
