/**
 * Client-side sender for consumption-log entries (F13). Every entry carries a client id, so
 * the server stores it once however many times it is sent (W6).
 *
 * Contract (POST /api/log, JSON):
 *   { clientId: string (uuid), scanId: string (uuid), quantity: number (g or ml), eatenAt?: ISO string }
 *   → 200/201 { id } on success (200 when that clientId was already stored).
 *
 * Offline queue (Phase 7, docs/decisions/0003-offline-cache.md):
 * - Offline, or the request fails with a network error (or 502/503/504), the entry is stored
 *   in IndexedDB and `sendLog` returns { status: "queued" }. `eatenAt` is fixed to "now" at
 *   that moment so a late replay doesn't change when it was eaten.
 * - Queued entries are tied to the signed-in session (the `nl_scope` cookie set by the proxy).
 *   They are only ever sent while that same session is signed in, and are deleted when it
 *   changes or on sign-out (with the service worker's offline caches), so one person's log can
 *   never be sent into another person's account on a shared phone.
 * - Replayed on `online` events, on app start (startLogQueue, called by the service-worker
 *   registration on every page) and by Background Sync in the service worker where supported.
 *
 * The IndexedDB layout is shared with public/sw.js: keep QUEUE_DB/QUEUE_STORE/SYNC_TAG in step.
 */

import { readScopeCookie } from "./sw-policy";

export interface LogEntryInput {
  clientId: string;
  scanId: string;
  quantity: number;
  eatenAt?: string;
  /** One of the people the account shops for; left out for the account holder. */
  personId?: string;
}

export type SendResult = { status: "sent"; id: string } | { status: "queued" } | { status: "error"; error: string };

export const QUEUE_DB = "nutrilens-offline";
export const QUEUE_STORE = "logs";
export const SYNC_TAG = "nl-log-queue";
/** Never keep more than this many unsent entries per session (oldest are kept; new ones refused). */
const MAX_QUEUED = 200;

interface QueuedLog {
  clientId: string;
  scope: string;
  entry: LogEntryInput;
  queuedAt: number;
}

export interface QueueState {
  /** Entries waiting to be sent for the signed-in session. */
  pending: number;
  /** Entries the server refused while replaying (e.g. the scan no longer exists) since page load. */
  rejected: number;
}

/** Outcome of one POST: sent, retry later, or refused for good. */
export type Outcome = "sent" | "retry" | "rejected";

/** HTTP status → what to do with a queued entry. 401/403 = signed out, 408/429/5xx = later. */
export function outcomeFor(status: number): Outcome {
  if (status >= 200 && status < 300) return "sent";
  if (status >= 500 || status === 401 || status === 403 || status === 408 || status === 429) return "retry";
  return "rejected";
}

/** Whether a failed live send should be queued instead of reported (transient server trouble). */
export function shouldQueueStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

// ---- IndexedDB -------------------------------------------------------------------------

function hasIdb(): boolean {
  return typeof indexedDB !== "undefined";
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(QUEUE_DB, 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains(QUEUE_STORE)) db.createObjectStore(QUEUE_STORE, { keyPath: "clientId" }).createIndex("scope", "scope");
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error("blocked"));
  });
}

function done<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function withStore<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => Promise<T>): Promise<T> {
  const db = await openDb();
  try {
    const tx = db.transaction(QUEUE_STORE, mode);
    const result = await fn(tx.objectStore(QUEUE_STORE));
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    return result;
  } finally {
    db.close();
  }
}

async function allFor(scope: string): Promise<QueuedLog[]> {
  return withStore("readonly", (s) => done(s.index("scope").getAll(scope) as IDBRequest<QueuedLog[]>));
}

async function remove(clientId: string): Promise<void> {
  await withStore("readwrite", (s) => done(s.delete(clientId)).then(() => undefined));
}

/** Deletes queued entries of any session other than `keep` (all of them when null). */
async function dropOtherScopes(keep: string | null): Promise<void> {
  await withStore("readwrite", async (s) => {
    const all = (await done(s.getAll())) as QueuedLog[];
    for (const rec of all) if (!keep || rec.scope !== keep) s.delete(rec.clientId);
  });
}

// ---- State for the indicator -------------------------------------------------------------

let state: QueueState = { pending: 0, rejected: 0 };
const listeners = new Set<(s: QueueState) => void>();

function emit(next: Partial<QueueState>) {
  state = { ...state, ...next };
  for (const l of listeners) l(state);
}

function currentScope(): string | null {
  return typeof document === "undefined" ? null : readScopeCookie(document.cookie);
}

async function refreshCount(): Promise<void> {
  const scope = currentScope();
  if (!scope || !hasIdb()) return emit({ pending: 0 });
  try {
    emit({ pending: (await allFor(scope)).length });
  } catch {
    /* storage unavailable: nothing queued */
  }
}

export function getQueueState(): QueueState {
  return state;
}

/** Subscribe to queue changes; returns the unsubscribe function. */
export function subscribeQueue(listener: (s: QueueState) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// ---- Sending -----------------------------------------------------------------------------

async function post(entry: LogEntryInput): Promise<Response> {
  return fetch("/api/log", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(entry),
  });
}

async function enqueue(entry: LogEntryInput): Promise<SendResult> {
  const scope = currentScope();
  // Not signed in (or storage blocked): there is nobody to queue the entry for.
  if (!scope || !hasIdb()) return { status: "error", error: "offline" };
  try {
    const existing = await allFor(scope);
    if (existing.length >= MAX_QUEUED && !existing.some((r) => r.clientId === entry.clientId)) return { status: "error", error: "queue_full" };
    const rec: QueuedLog = {
      clientId: entry.clientId,
      scope,
      entry: { ...entry, eatenAt: entry.eatenAt ?? new Date().toISOString() },
      queuedAt: Date.now(),
    };
    await withStore("readwrite", (s) => done(s.put(rec)).then(() => undefined));
  } catch {
    return { status: "error", error: "offline" };
  }
  void refreshCount();
  void registerSync();
  return { status: "queued" };
}

async function registerSync(): Promise<void> {
  try {
    if (!("serviceWorker" in navigator)) return;
    const reg = (await navigator.serviceWorker.ready) as ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } };
    await reg.sync?.register(SYNC_TAG);
  } catch {
    /* no Background Sync (Safari, Firefox): replayed on `online` and on the next app start */
  }
}

export async function sendLog(entry: LogEntryInput): Promise<SendResult> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return enqueue(entry);
  let res: Response;
  try {
    res = await post(entry);
  } catch {
    return enqueue(entry); // network error: offline, or the connection dropped
  }
  if (shouldQueueStatus(res.status)) return enqueue(entry);
  const data = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
  if (res.ok && data.id) return { status: "sent", id: data.id };
  return { status: "error", error: data.error ?? `http_${res.status}` };
}

export function newClientId(): string {
  return crypto.randomUUID();
}

let replaying: Promise<void> | null = null;

/** Sends every queued entry of the signed-in session. Safe to call any time (one run at a time). */
export function replayQueue(): Promise<void> {
  replaying ??= (async () => {
    const scope = currentScope();
    if (!hasIdb()) return;
    try {
      await dropOtherScopes(scope);
      if (!scope) return emit({ pending: 0 });
      let rejected = 0;
      for (const rec of await allFor(scope)) {
        if (currentScope() !== scope) break; // signed out mid-replay
        let status: number;
        try {
          status = (await post(rec.entry)).status;
        } catch {
          break; // still offline
        }
        const outcome = outcomeFor(status);
        if (outcome === "retry") {
          if (status === 401 || status === 403) break;
          continue;
        }
        if (outcome === "rejected") rejected += 1;
        await remove(rec.clientId);
      }
      if (rejected) emit({ rejected: state.rejected + rejected });
    } catch {
      /* storage error: try again next time */
    } finally {
      await refreshCount();
    }
  })().finally(() => {
    replaying = null;
  });
  return replaying;
}

/** Deletes every queued entry on this device (sign-out). */
export async function clearLogQueue(): Promise<void> {
  if (!hasIdb()) return;
  try {
    await dropOtherScopes(null);
  } catch {
    /* nothing stored */
  }
  emit({ pending: 0 });
}

/** Dismiss the "couldn't be saved" notice. */
export function acknowledgeRejected(): void {
  emit({ rejected: 0 });
}

let started = false;

/** Wires up replay triggers once per page: now, on `online`, and when the worker replays. */
export function startLogQueue(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  window.addEventListener("online", () => void replayQueue());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && navigator.onLine) void replayQueue();
  });
  navigator.serviceWorker?.addEventListener("message", (e: MessageEvent<{ type?: string }>) => {
    if (e.data?.type === "nl-log-queue-changed") void refreshCount();
  });
  if (navigator.onLine) void replayQueue();
  else void refreshCount();
}
