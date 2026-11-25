/** Page-side helpers for talking to public/sw.js. Browser only; every function is a no-op without a worker. */

import { readScopeCookie } from "./sw-policy";

/** Sends a message to the active service worker and waits (briefly) for its reply. */
export async function askWorker<T>(message: Record<string, unknown>, timeoutMs = 1500): Promise<T | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  const target = navigator.serviceWorker.controller ?? (await navigator.serviceWorker.getRegistration())?.active ?? null;
  if (!target) return null;
  return new Promise<T | null>((resolve) => {
    const channel = new MessageChannel();
    const timer = window.setTimeout(() => resolve(null), timeoutMs);
    channel.port1.onmessage = (e: MessageEvent<T>) => {
      window.clearTimeout(timer);
      resolve(e.data);
    };
    target.postMessage(message, [channel.port2]);
  });
}

/** The signed-in session's offline scope as this page sees it (null = nobody signed in). */
export function pageScope(): string | null {
  return typeof document === "undefined" ? null : readScopeCookie(document.cookie);
}

/** Tells the worker which session is signed in; it deletes any other session's saved pages. */
export function reportScope(): Promise<unknown> {
  return askWorker({ type: "scope", scope: pageScope() });
}

/** Asks the worker to delete every personal saved page and queued log now. */
export function purgeWorker(): Promise<unknown> {
  return askWorker({ type: "purge" });
}

export interface PageStatus {
  saved: boolean;
  offline: boolean;
  storedAt?: number;
  /** The address the page was requested at, when the offline page stood in for it. */
  url?: string | null;
}

export function pageStatus(): Promise<PageStatus | null> {
  return askWorker<PageStatus>({ type: "page-status" });
}

export interface SavedItem {
  url: string;
  title: string;
  storedAt: number;
}

export async function savedResults(): Promise<SavedItem[]> {
  const scope = pageScope();
  if (!scope) return [];
  const r = await askWorker<{ items: SavedItem[] }>({ type: "list-saved", scope });
  return r?.items ?? [];
}

export function formatSavedAt(ms: number): string {
  if (!ms) return "";
  return new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short" }).format(new Date(ms));
}
