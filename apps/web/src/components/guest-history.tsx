"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import s from "./ui.module.css";

/**
 * Guest history lives in the browser until the person creates an account (loophole B6).
 * Only product ids and times are stored — never health data.
 */
const KEY = "nl_guest_history_2";
/** Views from before the fresh start of 2026-12-27: deleted, never offered for the account's history. */
const OLD_KEY = "nl_guest_history";
const MAX = 50;

type Entry = { id: string; at: number };

function forgetOld(): void {
  try {
    localStorage.removeItem(OLD_KEY);
  } catch {
    /* storage disabled: nothing to clear */
  }
}

function readRaw(): string {
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

function parse(raw: string): Entry[] {
  try {
    const v = JSON.parse(raw || "[]") as unknown;
    return Array.isArray(v) ? (v.filter((x) => x && typeof x.id === "string") as Entry[]) : [];
  } catch {
    return [];
  }
}

function read(): Entry[] {
  return parse(readRaw());
}

/** Another tab changing guest history updates the prompt. */
function subscribeStorage(onChange: () => void): () => void {
  forgetOld();
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

/** Records a product view on public pages. */
export function GuestHistoryRecorder({ productId }: { productId: string }) {
  useEffect(() => {
    forgetOld();
    const list = [{ id: productId, at: Date.now() }, ...read().filter((e) => e.id !== productId)].slice(0, MAX);
    try {
      localStorage.setItem(KEY, JSON.stringify(list));
      // Ask the browser not to evict this storage (loophole W5); harmless if refused.
      void navigator.storage?.persist?.();
    } catch {
      /* storage full or disabled: guest history is best-effort */
    }
  }, [productId]);
  return null;
}

/** One merge at a time in this tab, even when React runs the effect twice (fix plan P4-02). */
let inFlight = false;

/**
 * Once signed in: asks before adding what was viewed as a guest on this browser to the account
 * (fix list 2026-11-28 P1-9: a guest's Milo view was merged into the admin's history when the
 * admin signed in on the same browser). "No" clears it from the browser.
 */
export function GuestHistoryMerge() {
  const router = useRouter();
  // Read from the browser's storage; nothing on the server (no prompt in the first HTML).
  const raw = useSyncExternalStore(subscribeStorage, readRaw, () => "");
  const n = useMemo(() => parse(raw).length, [raw]);
  const [state, setState] = useState<"ask" | "sending" | "done" | "failed">("ask");
  if (!n || state === "done") return null;

  const add = () => {
    if (inFlight) return;
    const list = read();
    if (!list.length) {
      setState("done");
      return;
    }
    inFlight = true;
    setState("sending");
    // Cleared before sending, so a second mount or tab doesn't send the same views again.
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* storage disabled: the server's idempotency still holds */
    }
    fetch("/api/me/guest-merge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(list),
    })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        const { merged } = (await r.json()) as { merged?: number };
        setState("done");
        if (merged) router.refresh();
      })
      .catch(() => {
        setState("failed");
        // Put them back to try again (newer views first, no duplicates).
        try {
          const now = read();
          const merged = [...now, ...list.filter((e) => !now.some((x) => x.id === e.id))].slice(0, MAX);
          localStorage.setItem(KEY, JSON.stringify(merged));
        } catch {
          /* best-effort */
        }
      })
      .finally(() => {
        inFlight = false;
      });
  };

  const discard = () => {
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* storage disabled: nothing to clear */
    }
    setState("done");
  };

  return (
    <section className={s.banner} role="region" aria-label="Products viewed before signing in">
      <p>
        {n === 1
          ? "Add 1 product you viewed as a guest on this browser to this account's history?"
          : `Add ${n} products you viewed as a guest on this browser to this account's history?`}{" "}
        If someone else used this browser, choose &quot;No&quot;.
      </p>
      {state === "failed" && <p role="alert">That didn&apos;t work. Try again in a moment.</p>}
      <div className={s.row3}>
        <button type="button" className={s.btn} onClick={add} disabled={state === "sending"}>
          {state === "sending" ? "Adding…" : "Add to my history"}
        </button>
        <button type="button" className={s.btnSecondary} onClick={discard} disabled={state === "sending"}>
          No, clear them
        </button>
      </div>
    </section>
  );
}
