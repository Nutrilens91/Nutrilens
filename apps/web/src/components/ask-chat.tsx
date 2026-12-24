"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { AskAnswer } from "@/server/ask";
import f from "./forms.module.css";
import r from "./result.module.css";
import s from "./ui.module.css";

interface Turn {
  question: string;
  answer: AskAnswer | null;
}

const ERRORS: Record<string, string> = {
  limit: "You've reached today's limit for questions. Please try again tomorrow.",
  no_consent: "AI advice is turned off. Turn it on in your profile to ask questions.",
  not_found: "This result isn't available any more. Scan the product again.",
  off: "Questions aren't available right now.",
};

/**
 * The conversation on "Ask about this product" (personal nutrition AI plan, 2026-12-23). Each
 * question is sent to /api/ask with the result it is about and the turns so far; the answer comes
 * back already checked (ask.ts). Nothing is stored: the conversation is this component's state.
 *
 * `first`: a question tapped on the result page, asked as soon as the page opens.
 */
export function AskChat({ target, first, suggestions, maxLength }: { target: { scan?: string; product?: string; for?: string }; first?: string; suggestions: readonly string[]; maxLength: number }) {
  const uid = useId();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const started = useRef(false);
  const live = useRef<HTMLDivElement>(null);

  async function ask(question: string) {
    const q = question.trim();
    if (q.length < 3 || busy) return;
    setBusy(true);
    setError("");
    const earlier = turns.filter((t) => t.answer?.kind === "answer").map((t) => ({ question: t.question, answer: (t.answer as { text: string }).text }));
    setTurns((all) => [...all, { question: q, answer: null }]);
    setText("");
    let answer: AskAnswer | null = null;
    let problem = "";
    try {
      const res = await fetch("/api/ask", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...target, question: q, earlier }) });
      const data = (await res.json().catch(() => ({}))) as AskAnswer & { error?: string };
      if (res.ok && data.kind) answer = data;
      else problem = ERRORS[data.error ?? ""] ?? "Couldn't send that. Check your connection and try again.";
    } catch {
      problem = "Couldn't send that. Check your connection and try again.";
    }
    setTurns((all) => (answer ? all.map((t, i) => (i === all.length - 1 ? { ...t, answer } : t)) : all.slice(0, -1)));
    if (problem) {
      setError(problem);
      setText(q);
    }
    setBusy(false);
    live.current?.scrollIntoView({ block: "nearest" });
  }

  // A question tapped on the result page: asked once, when the page opens.
  useEffect(() => {
    if (!first || started.current) return;
    started.current = true;
    void ask(first);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void ask(text);
  }

  const asked = new Set(turns.map((t) => t.question));
  return (
    <div className={r.chat}>
      <div className={r.chatTurns} aria-live="polite">
        {turns.map((t, i) => (
          <div key={i} className={r.chatTurn}>
            <p className={r.chatQuestion}>{t.question}</p>
            {t.answer === null ? (
              <p className={r.chatAnswer} role="status">
                Thinking…
              </p>
            ) : t.answer.kind === "medical" ? (
              <div className={r.chatRefusal}>
                <p>
                  <strong>{t.answer.title}</strong>
                </p>
                <p>{t.answer.text}</p>
              </div>
            ) : (
              <div className={r.chatAnswer}>
                <p>{t.answer.text}</p>
                {t.answer.kind === "answer" && <p className={r.chatBasis}>Based on: {t.answer.basedOn.join(" · ")}</p>}
              </div>
            )}
          </div>
        ))}
        <div ref={live} />
      </div>

      {suggestions.some((q) => !asked.has(q)) && (
        <div className={f.pills}>
          {suggestions
            .filter((q) => !asked.has(q))
            .map((q) => (
              <button key={q} type="button" className={r.chatChip} onClick={() => void ask(q)} disabled={busy}>
                {q}
              </button>
            ))}
        </div>
      )}

      {error && (
        <p role="alert" className={f.error}>
          {error}
        </p>
      )}
      <form className={r.chatForm} onSubmit={submit}>
        <label htmlFor={`${uid}-q`} className="visually-hidden">
          Your question
        </label>
        <input
          id={`${uid}-q`}
          className={f.input}
          value={text}
          maxLength={maxLength}
          placeholder="Ask anything about this product"
          autoComplete="off"
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" className={s.btn} disabled={busy || text.trim().length < 3}>
          {busy ? "Sending…" : "Ask"}
        </button>
      </form>
      <p className={s.note}>Written by AI from the facts listed under each answer. Product information, not medical advice.</p>
    </div>
  );
}
