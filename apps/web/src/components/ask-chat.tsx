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

export interface AskChatTarget {
  scan?: string;
  product?: string;
  /** A pack NutriLens has no record of, and what the shopper calls it. */
  unlisted?: boolean;
  what?: string;
  for?: string;
}

const ERRORS: Record<string, string> = {
  limit: "You've reached today's limit for questions. Please try again tomorrow.",
  no_consent: "AI advice is turned off. Turn it on in your profile to ask questions.",
  not_found: "This result isn't available any more. Scan the product again.",
  off: "Questions aren't available right now.",
  invalid: "That couldn't be read. Use plain text, and keep what the pack says under 2,000 characters.",
  too_large: "That is too long. Type the ingredients and the lines that matter, not the whole pack.",
};

/**
 * The conversation on "Ask about this product" (personal nutrition AI plan, 2026-12-23). Each
 * question is sent to /api/ask with the result it is about and the turns so far; the answer comes
 * back already checked (ask.ts). Nothing is stored: the conversation is this component's state.
 *
 * "What does the pack say?" (2026-12-26): the shopper types what they read on the pack in their
 * hand. It travels with that question and every one after it. The server's rules check those
 * words against the person's allergies first, and that check (`answer.pack`) is shown above the
 * AI's words whatever they are. `packOpen`: the box starts open (a product the rules couldn't rate).
 *
 * `first`: a question tapped on the result page, asked as soon as the page opens.
 */
export function AskChat({
  target,
  first,
  suggestions,
  maxLength,
  maxPack,
  packOpen = false,
  who = null,
  ai = true,
}: {
  target: AskChatTarget;
  first?: string;
  suggestions: readonly string[];
  maxLength: number;
  maxPack: number;
  packOpen?: boolean;
  /** The first name of the person this is for; null for the account holder. */
  who?: string | null;
  /** False when the adviser is switched off: only the pack box, checked by the fixed rules. */
  ai?: boolean;
}) {
  const uid = useId();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [packDraft, setPackDraft] = useState("");
  /** What the pack says, once sent: it stays with the conversation. */
  const [pack, setPack] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const started = useRef(false);
  const live = useRef<HTMLDivElement>(null);

  async function ask(question: string, opts: { pack?: string; shown?: string } = {}) {
    const q = question.trim();
    const says = (opts.pack ?? pack).trim();
    if ((q.length < 3 && !opts.pack) || busy) return;
    setBusy(true);
    setError("");
    const earlier = turns.filter((t) => t.answer?.kind === "answer").map((t) => ({ question: t.question.slice(0, 300), answer: (t.answer as { text: string }).text }));
    setTurns((all) => [...all, { question: opts.shown ?? q, answer: null }]);
    setText("");
    let answer: AskAnswer | null = null;
    let problem = "";
    try {
      const res = await fetch("/api/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...target, ...(q ? { question: q } : {}), ...(says ? { pack: says } : {}), earlier }),
      });
      const data = (await res.json().catch(() => ({}))) as AskAnswer & { error?: string };
      if (res.ok && data.kind) answer = data;
      else problem = ERRORS[data.error ?? ""] ?? "Couldn't send that. Check your connection and try again.";
    } catch {
      problem = "Couldn't send that. Check your connection and try again.";
    }
    setTurns((all) => (answer ? all.map((t, i) => (i === all.length - 1 ? { ...t, answer } : t)) : all.slice(0, -1)));
    if (problem) {
      setError(problem);
      if (!opts.pack) setText(q);
    } else if (opts.pack) setPack(says);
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

  function submitPack(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const says = packDraft.replace(/\s+/g, " ").trim();
    if (says.length < 3) return;
    void ask("", { pack: says, shown: `The pack says: ${says}` });
  }

  const asked = new Set(turns.map((t) => t.question));
  const list = new Intl.ListFormat("en", { type: "disjunction" });
  return (
    <div className={r.chat}>
      <details className={r.fold} open={packOpen} data-pack-box>
        <summary>{pack ? "Change what the pack says" : `Tell me what ${who ? `${who}'s` : "your"} pack says`}</summary>
        <form className={r.packBox} onSubmit={submitPack}>
          <label htmlFor={`${uid}-pack`}>
            Type what is printed on the pack: the ingredients, the &ldquo;contains&rdquo; and &ldquo;may contain&rdquo; lines, and any figures from the
            nutrition table (for example &ldquo;salt 1.2 g per 100 g&rdquo;).
          </label>
          <textarea
            id={`${uid}-pack`}
            className={f.input}
            value={packDraft}
            maxLength={maxPack}
            rows={5}
            placeholder="Ingredients: wheat flour, palm oil, salt… May contain: …"
            onChange={(e) => setPackDraft(e.target.value)}
          />
          <button type="submit" className={s.btn} disabled={busy || packDraft.trim().length < 3}>
            {busy ? "Checking…" : "Check what I typed"}
          </button>
          <p className={s.note}>
            NutriLens&apos;s fixed rules check your words against {who ? `${who}'s` : "your"} allergies{ai ? " first; the AI then advises" : " and avoid list"}. Only what you type is
            checked, so type the label as it is printed.
          </p>
        </form>
      </details>

      <div className={r.chatTurns} aria-live="polite">
        {turns.map((t, i) => (
          <div key={i} className={r.chatTurn}>
            <p className={r.chatQuestion}>{t.question}</p>
            {t.answer === null ? (
              <p className={r.chatAnswer} role="status">
                {ai ? "Thinking…" : "Checking…"}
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
                {t.answer.kind === "answer" &&
                  t.answer.pack &&
                  (t.answer.pack.found.length > 0 ? (
                    <div className={`${r.packFound} ${s.bad}`} role="alert" data-pack-check="found">
                      NutriLens&apos;s rules found this in what you typed. {who ? `Don't give it to ${who}:` : "Don't have it:"}
                      <ul>
                        {t.answer.pack.found.map((x) => (
                          <li key={x}>{x}</li>
                        ))}
                      </ul>
                    </div>
                  ) : t.answer.pack.checkedFor.length > 0 ? (
                    <div className={`${r.packFound} ${s.neutral}`} role="note" data-pack-check="none">
                      NutriLens&apos;s rules found no {list.format(t.answer.pack.checkedFor)} in what you typed. That covers only the words you typed:
                      read the whole ingredient list and the &ldquo;may contain&rdquo; line.
                    </div>
                  ) : null)}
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
      {ai && (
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
      )}
      <p className={s.note}>
        {ai ? "Written by AI from the facts listed under each answer." : "Checked by NutriLens's fixed rules. No AI is used and nothing you type is kept."} Product information, not medical
        advice.
      </p>
    </div>
  );
}
