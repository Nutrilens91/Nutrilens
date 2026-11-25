"use client";

import { useEffect, useState } from "react";
import { clearLogQueue, replayQueue, startLogQueue } from "@/lib/log-queue";
import { formatSavedAt, pageStatus, purgeWorker, reportScope } from "@/lib/sw-client";

/**
 * Registers the service worker (public/sw.js) and keeps it told who is signed in.
 * Rendered once, in the root layout. Also:
 * - starts the offline log queue (replay now, on `online`, on return to the tab);
 * - before a sign-out form is sent, tries to send queued logs, then has the worker delete
 *   saved results and the queue (the server's Clear-Site-Data and the worker's own check of
 *   the sign-out request do the same: three independent layers, see decision 0003);
 * - shows "saved copy" when the worker answered this page from its cache.
 */

const SIGN_OUT_PATHS = ["/api/auth/sign-out", "/api/auth/sign-out-all"];
const SIGN_OUT_FLUSH_MS = 3000;

function isSignOutForm(form: HTMLFormElement): boolean {
  try {
    return SIGN_OUT_PATHS.includes(new URL(form.action, location.href).pathname);
  } catch {
    return false;
  }
}

function onSubmitCapture(e: SubmitEvent) {
  const form = e.target;
  if (!(form instanceof HTMLFormElement) || !isSignOutForm(form) || e.defaultPrevented) return;
  e.preventDefault();
  const button = e.submitter instanceof HTMLButtonElement ? e.submitter : null;
  if (button) button.disabled = true;
  const timeout = new Promise((r) => window.setTimeout(r, SIGN_OUT_FLUSH_MS));
  void (async () => {
    try {
      if (navigator.onLine) await Promise.race([replayQueue(), timeout]);
      await Promise.all([purgeWorker(), clearLogQueue()]);
    } finally {
      // Native submit: no submit event, so this handler doesn't run again.
      HTMLFormElement.prototype.submit.call(form);
    }
  })();
}

function whenIdle(fn: () => void) {
  const run = () => (typeof window.requestIdleCallback === "function" ? window.requestIdleCallback(fn, { timeout: 4000 }) : window.setTimeout(fn, 1500));
  if (document.readyState === "complete") run();
  else window.addEventListener("load", run, { once: true });
}

export function ServiceWorkerRegistration() {
  const [savedAt, setSavedAt] = useState<number | null>(null);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    document.addEventListener("submit", onSubmitCapture, true);

    if (process.env.NODE_ENV !== "production") {
      // No worker in development: it would keep serving stale dev bundles.
      void navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => void r.unregister()));
      return () => document.removeEventListener("submit", onSubmitCapture, true);
    }

    const onController = () => void reportScope();
    navigator.serviceWorker.addEventListener("controllerchange", onController);
    startLogQueue();

    if (navigator.serviceWorker.controller) {
      void reportScope();
      void pageStatus().then((s) => {
        if (s?.saved) setSavedAt(s.storedAt ?? 0);
      });
    }

    whenIdle(() => {
      navigator.serviceWorker
        .register("/sw.js", { scope: "/", updateViaCache: "none" })
        .then(() => reportScope())
        .catch(() => {
          /* unsupported or blocked (e.g. private mode): the app works without it */
        });
    });

    return () => {
      document.removeEventListener("submit", onSubmitCapture, true);
      navigator.serviceWorker.removeEventListener("controllerchange", onController);
    };
  }, []);

  if (savedAt === null) return null;
  const when = formatSavedAt(savedAt);
  return (
    <div className="saved-copy-banner" role="status">
      <p>
        <strong>Saved copy.</strong> You&apos;re offline, so this is the version saved on this device{when ? ` on ${when}` : ""}. It may be out of
        date.
      </p>
      <button type="button" className="saved-copy-close" onClick={() => location.reload()}>
        Try again
      </button>
    </div>
  );
}
