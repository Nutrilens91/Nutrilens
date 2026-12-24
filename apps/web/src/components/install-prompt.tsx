"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import s from "./install-prompt.module.css";

/**
 * "Install NutriLens" card.
 * - Android/desktop Chrome: uses the browser's `beforeinstallprompt` (only fired once the app
 *   is installable and the user has engaged), so the button opens the real install dialog.
 * - iOS Safari has no install API: a short "Share → Add to Home Screen" hint instead.
 * Shown only on the main shopper pages, never when already installed. "Not now" is
 * remembered on this device for 60 days.
 * Not on someone's first visit either: straight after sign-up it covered "Getting started" on
 * Home, one more thing to deal with before they had checked a product (tester feedback 2026-12-23).
 */

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const KEY = "nl-install-dismissed";
const SNOOZE_MS = 60 * 24 * 60 * 60 * 1000;
// Signed-in pages only. Guests on /browse/* are mostly first visits (often from a shared link or
// a guest scan): a card appearing after load there is premature and, being the largest text on
// a short page, became the page's LCP (≈3 s on /browse/scan under Lighthouse's 3G profile).
const SHOW_ON = ["/home", "/history"];

function dismissedRecently(): boolean {
  try {
    const t = Number(localStorage.getItem(KEY) ?? 0);
    return t > 0 && Date.now() - t < SNOOZE_MS;
  } catch {
    return true; // storage blocked: don't nag
  }
}

function remember() {
  try {
    localStorage.setItem(KEY, String(Date.now()));
  } catch {
    /* storage blocked */
  }
}

const VISITS_KEY = "nl-visits";
const SEEN_KEY = "nl-visit-counted";
let visits: number | null = null;

/** How many browser sessions have opened the app on this device, this one included. Counted once a session. */
function visitCount(): number {
  if (visits !== null) return visits;
  try {
    let n = Number(localStorage.getItem(VISITS_KEY) ?? 0) || 0;
    if (!sessionStorage.getItem(SEEN_KEY)) {
      n += 1;
      localStorage.setItem(VISITS_KEY, String(n));
      sessionStorage.setItem(SEEN_KEY, "1");
    }
    visits = n;
  } catch {
    visits = 0; // storage blocked: don't nag
  }
  return visits;
}

function isStandalone(): boolean {
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/** iPhone/iPad Safari (iPadOS reports a Mac with touch). Other iOS browsers say CriOS/FxiOS/EdgiOS. */
export function isIosSafari(ua: string, maxTouchPoints: number): boolean {
  const ios = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);
  return ios && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA\/|FBAN|FBAV|Instagram|WhatsApp/.test(ua);
}

const noSubscribe = () => () => {};
type Env = "server" | "skip" | "ios" | "other";
function clientEnv(): Env {
  if (isStandalone() || dismissedRecently() || visitCount() < 2) return "skip";
  return isIosSafari(navigator.userAgent, navigator.maxTouchPoints) ? "ios" : "other";
}

export function InstallPrompt() {
  const pathname = usePathname();
  const env = useSyncExternalStore<Env>(noSubscribe, clientEnv, () => "server");
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [hidden, setHidden] = useState(false);
  const ios = env === "ios";

  useEffect(() => {
    if (env === "skip" || env === "server") return;
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setDeferred(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      remember();
      setHidden(true);
      setDeferred(null);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, [env]);

  const onPage = SHOW_ON.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  if (hidden || env === "skip" || env === "server" || !onPage || (!deferred && !ios)) return null;

  function dismiss() {
    remember();
    setHidden(true);
  }

  async function install() {
    if (!deferred) return;
    await deferred.prompt();
    const choice = await deferred.userChoice.catch(() => ({ outcome: "dismissed" as const }));
    if (choice.outcome === "dismissed") remember();
    setDeferred(null);
    setHidden(true);
  }

  return (
    <aside className={s.card} aria-labelledby="install-title">
      <p id="install-title" className={s.title}>
        Install NutriLens
      </p>
      {deferred ? (
        <p className={s.text}>Add it to your home screen for quicker scanning. Your recent results stay readable offline.</p>
      ) : (
        <p className={s.text}>
          Tap <strong>Share</strong>{" "}
          <svg className={s.icon} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 3v12M8 7l4-4 4 4M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
          </svg>{" "}
          then <strong>Add to Home Screen</strong>.
        </p>
      )}
      <div className={s.actions}>
        {deferred && (
          <button type="button" className={s.primary} onClick={() => void install()}>
            Install
          </button>
        )}
        <button type="button" className={s.secondary} onClick={dismiss}>
          {deferred ? "Not now" : "Got it"}
        </button>
      </div>
    </aside>
  );
}
