"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * Guest history lives in the browser until the person creates an account (loophole B6).
 * Only product ids and times are stored — never health data.
 */
const KEY = "nl_guest_history";
const MAX = 50;

type Entry = { id: string; at: number };

function read(): Entry[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? (v.filter((x) => x && typeof x.id === "string") as Entry[]) : [];
  } catch {
    return [];
  }
}

/** Records a product view on public pages. */
export function GuestHistoryRecorder({ productId }: { productId: string }) {
  useEffect(() => {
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

/** Once signed in: sends guest history to the account once, then clears it. */
export function GuestHistoryMerge() {
  const router = useRouter();
  useEffect(() => {
    if (inFlight) return;
    const list = read();
    if (!list.length) return;
    inFlight = true;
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
        if (merged) router.refresh();
      })
      .catch(() => {
        // Put them back to try again next visit (newer views first, no duplicates).
        try {
          const now = read();
          const merged = [...now, ...list.filter((e) => !now.some((n) => n.id === e.id))].slice(0, MAX);
          localStorage.setItem(KEY, JSON.stringify(merged));
        } catch {
          /* best-effort */
        }
      })
      .finally(() => {
        inFlight = false;
      });
  }, [router]);
  return null;
}
