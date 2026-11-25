"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { acknowledgeRejected, getQueueState, replayQueue, startLogQueue, subscribeQueue, type QueueState } from "@/lib/log-queue";
import s from "./offline-status.module.css";

/**
 * "N entries waiting to send" indicator for the offline log queue (W6). Drop it next to the
 * log form (or anywhere in the private area); it renders nothing while the queue is empty.
 *
 *   import { OfflineStatus } from "@/components/offline-status";
 *   <OfflineStatus />
 *
 * After `sendLog()` returns { status: "queued" } the count updates by itself. A polite live
 * region announces changes; "Send now" retries straight away.
 */

const EMPTY: QueueState = { pending: 0, rejected: 0 };
const noSubscribe = () => () => {};

export function OfflineStatus({ className }: { className?: string }) {
  const queue = useSyncExternalStore(subscribeQueue, getQueueState, () => EMPTY);
  const online = useSyncExternalStore(
    (cb) => {
      window.addEventListener("online", cb);
      window.addEventListener("offline", cb);
      return () => {
        window.removeEventListener("online", cb);
        window.removeEventListener("offline", cb);
      };
    },
    () => navigator.onLine,
    () => true,
  );
  const hydrated = useSyncExternalStore(noSubscribe, () => true, () => false);
  const [sending, setSending] = useState(false);

  useEffect(() => startLogQueue(), []);

  async function sendNow() {
    setSending(true);
    try {
      await replayQueue();
    } finally {
      setSending(false);
    }
  }

  const { pending, rejected } = hydrated ? queue : EMPTY;
  const n = (k: number) => (k === 1 ? "1 entry" : `${k} entries`);
  return (
    <div className={`${s.wrap} ${className ?? ""}`} role="status" aria-live="polite">
      {pending > 0 && (
        <p className={s.pending}>
          <span>
            {n(pending)} waiting to send{online ? "." : ". They'll send when you're back online."}
          </span>
          {online && (
            <button type="button" className={s.action} onClick={() => void sendNow()} disabled={sending}>
              {sending ? "Sending…" : "Send now"}
            </button>
          )}
        </p>
      )}
      {rejected > 0 && (
        <p className={s.rejected}>
          <span>{n(rejected)} couldn&apos;t be saved (the product may have been removed).</span>
          <button type="button" className={s.action} onClick={acknowledgeRejected}>
            Dismiss
          </button>
        </p>
      )}
    </div>
  );
}
