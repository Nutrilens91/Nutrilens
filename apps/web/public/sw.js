/* NutriLens service worker (Phase 7: offline shell, recent results, queued logs).
 *
 * Hand-written, no dependencies, no build step. The cache rules below mirror
 * src/lib/sw-policy.ts; src/lib/sw-policy.test.ts loads this file and checks they agree.
 * Design and privacy reasoning: docs/decisions/0003-offline-cache.md. In short:
 * - Personal pages and APIs are never stored, except recently opened results (/scans/:id),
 *   which go into a cache named after the signed-in SESSION (nl-user-<scope>). It is capped
 *   (20 pages, 7 days) and deleted on any sign-in/sign-up/sign-out, on a session change, and
 *   whenever a page reports that nobody is signed in.
 * - Public pages may be kept as saved copies; auth pages, /api, /admin and /dev never are.
 */
"use strict";

// ---- Policy (keep in step with src/lib/sw-policy.ts) ------------------------------------

const SW_VERSION = "p7-3";
const CACHE = {
  shell: "nl-shell-" + SW_VERSION,
  static: "nl-static",
  public: "nl-public-" + SW_VERSION,
  meta: "nl-meta",
  userPrefix: "nl-user-2-",
};
const LIMITS = {
  userEntries: 20,
  userMaxAgeMs: 7 * 24 * 60 * 60 * 1000,
  publicEntries: 40,
  publicMaxAgeMs: 7 * 24 * 60 * 60 * 1000,
  staticEntries: 250,
  networkTimeoutMs: 6000,
};
const SCOPE_COOKIE = "nl_scope";
const SCOPE_HEADER = "x-nl-scope";
const SCOPE_RE = /^[A-Za-z0-9_-]{16,64}$/;

const ROUTE_PUBLIC_EXACT = ["/", "/browse", "/compare", "/privacy", "/terms", "/disclosure", "/manifest.webmanifest", "/robots.txt", "/sitemap.xml"];
const ROUTE_PUBLIC_PREFIX = ["/p/", "/browse/", "/vendor/", "/about", "/help", "/legal/", "/sign-in", "/sign-up", "/check-email", "/verify-email", "/forgot-password", "/reset-password"];
const NEVER_STORE_PREFIX = ["/api/", "/admin", "/dev", "/sign-in", "/sign-up", "/check-email", "/verify-email", "/forgot-password", "/reset-password", "/mfa", "/onboarding", "/offline"];
const PUBLIC_STORE_EXACT = ["/", "/browse", "/compare", "/privacy", "/terms", "/disclosure"];
const PUBLIC_STORE_PREFIX = ["/p/", "/browse/", "/help", "/about", "/legal/"];
const SCAN_RE = /^\/scans\/[0-9a-fA-F-]{36}$/;

function isPublicPath(path) {
  if (ROUTE_PUBLIC_EXACT.indexOf(path) >= 0) return true;
  return ROUTE_PUBLIC_PREFIX.some((p) => path.startsWith(p));
}
function startsWithSegment(path, prefix) {
  if (prefix.endsWith("/")) return path.startsWith(prefix);
  return path === prefix || path.startsWith(prefix + "/");
}
function isNeverStored(path) {
  return NEVER_STORE_PREFIX.some((p) => startsWithSegment(path, p));
}
function isStorablePublic(path) {
  if (isNeverStored(path) || !isPublicPath(path)) return false;
  return PUBLIC_STORE_EXACT.indexOf(path) >= 0 || PUBLIC_STORE_PREFIX.some((p) => startsWithSegment(path, p));
}
function isUserResult(path) {
  return SCAN_RE.test(path);
}
function classify(req, origin) {
  let u;
  try {
    u = new URL(req.url);
  } catch {
    return "bypass";
  }
  if (u.origin !== origin) return "bypass";
  const path = u.pathname;
  if (req.method !== "GET" && req.method !== "HEAD") return path.startsWith("/api/auth/") ? "auth-mutation" : "bypass";
  if (req.method !== "GET") return "bypass";
  if (path === "/sw.js") return "bypass";
  if (path.startsWith("/_next/static/") || path.startsWith("/icons/")) return "static";
  if (req.mode !== "navigate") return "bypass";
  if (isNeverStored(path)) return "nav-network";
  if (isUserResult(path)) return "nav-user";
  if (isStorablePublic(path)) return "nav-public";
  return "nav-network";
}
function cacheKey(url, route) {
  const u = new URL(url);
  u.hash = "";
  if (route === "nav-user") u.search = "";
  return u.toString();
}
function isStorable(res, route) {
  if (res.status !== 200 || res.type !== "basic" || res.redirected) return false;
  if (!(res.contentType || "").startsWith("text/html")) return false;
  if (route === "nav-public") return res.scope === null;
  if (route === "nav-user") return res.scope !== null && SCOPE_RE.test(res.scope);
  return false;
}
function userCacheName(scope) {
  return CACHE.userPrefix + scope;
}
function staleCaches(names, currentScope) {
  const keep = [CACHE.shell, CACHE.static, CACHE.public, CACHE.meta];
  if (currentScope) keep.push(userCacheName(currentScope));
  return names.filter((n) => n.startsWith("nl-") && keep.indexOf(n) < 0);
}
function evictions(entries, now, max, maxAgeMs) {
  const out = [];
  const live = [];
  for (const e of entries) {
    if (!(e.storedAt > 0) || now - e.storedAt > maxAgeMs || e.storedAt > now + 60000) out.push(e.key);
    else live.push(e);
  }
  live.sort((a, b) => b.storedAt - a.storedAt);
  for (const e of live.slice(max)) out.push(e.key);
  return out;
}
function isFresh(storedAt, now, maxAgeMs) {
  return storedAt > 0 && now - storedAt <= maxAgeMs && storedAt <= now + 60000;
}
function assetsIn(html) {
  const out = new Set();
  const re = /(?:src|href)="(\/_next\/static\/[^"?#]+)"/g;
  let m;
  while ((m = re.exec(html))) out.add(m[1]);
  return Array.from(out);
}

// Exposed for the consistency test only (nothing reads it at runtime).
self.__nlPolicy = { SW_VERSION, CACHE, LIMITS, SCOPE_COOKIE, SCOPE_HEADER, classify, cacheKey, isStorable, staleCaches, evictions, isFresh, assetsIn, isPublicPath };

// ---- Runtime -----------------------------------------------------------------------------

const OFFLINE_URL = "/offline";
const SHELL_URLS = [
  OFFLINE_URL,
  "/manifest.webmanifest",
  "/icons/icon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-192.png",
  "/icons/apple-touch-icon.png",
];
const STORED_AT = "x-nl-stored-at";
const TITLE = "x-nl-title";
const SCOPE_KEY = "/__nl/scope";
const QUEUE_DB = "nutrilens-offline";
const QUEUE_STORE = "logs";
const SYNC_TAG = "nl-log-queue";

/** Session scope the user caches belong to (mirrored in the nl-meta cache across restarts). */
let currentScope;
/** Every navigation waits for an in-flight purge before reading a cache. */
let purging = Promise.resolve();
/** Pages served from a saved copy: clientId → time the copy was stored. */
const savedClients = new Map();

async function getScope() {
  if (currentScope !== undefined) return currentScope;
  try {
    const res = await (await caches.open(CACHE.meta)).match(SCOPE_KEY);
    const v = res ? await res.text() : "";
    currentScope = SCOPE_RE.test(v) ? v : null;
  } catch {
    currentScope = null;
  }
  return currentScope;
}

async function writeScope(scope) {
  currentScope = scope;
  const meta = await caches.open(CACHE.meta);
  if (scope) await meta.put(SCOPE_KEY, new Response(scope));
  else await meta.delete(SCOPE_KEY);
}

/** Switches the active session scope; everything belonging to any other session is deleted. */
function setScope(scope) {
  const next = scope && SCOPE_RE.test(scope) ? scope : null;
  purging = purging.then(async () => {
    const prev = await getScope();
    if (prev === next) return;
    await writeScope(next);
    const names = await caches.keys();
    await Promise.all(staleCaches(names, next).map((n) => caches.delete(n)));
    await clearQueue(next);
  }).catch(() => {});
  return purging;
}

/** Deletes every personal thing this worker holds: user caches, the scope and queued logs. */
function purgeUserData() {
  purging = purging.then(async () => {
    await writeScope(null);
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n.startsWith(CACHE.userPrefix)).map((n) => caches.delete(n)));
    await clearQueue(null);
    savedClients.clear();
  }).catch(() => {});
  return purging;
}

async function withStoredAt(res, extra) {
  const headers = new Headers(res.headers);
  headers.set(STORED_AT, String(Date.now()));
  if (extra) for (const k in extra) headers.set(k, extra[k]);
  const body = await res.blob();
  return new Response(body, { status: res.status, statusText: res.statusText, headers });
}

async function trim(cacheName, max, maxAgeMs) {
  const cache = await caches.open(cacheName);
  const reqs = await cache.keys();
  const entries = await Promise.all(
    reqs.map(async (r) => {
      const res = await cache.match(r);
      return { key: r.url, storedAt: Number((res && res.headers.get(STORED_AT)) || 0) };
    }),
  );
  await Promise.all(evictions(entries, Date.now(), max, maxAgeMs).map((k) => cache.delete(k)));
}

async function trimStatic() {
  const cache = await caches.open(CACHE.static);
  const reqs = await cache.keys();
  // Insertion order is kept by the Cache API: drop the oldest.
  const extra = reqs.length - LIMITS.staticEntries;
  for (let i = 0; i < extra; i++) await cache.delete(reqs[i]);
}

function titleOf(html) {
  const m = /<title[^>]*>([^<]{0,200})<\/title>/i.exec(html);
  return m ? m[1].replace(/&amp;/g, "&").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">") : "";
}

async function store(url, res, route) {
  const scope = res.headers.get(SCOPE_HEADER);
  const info = { status: res.status, type: res.type, redirected: res.redirected, contentType: res.headers.get("content-type"), scope };
  if (route === "nav-user") {
    // A personal page answered without a session (redirect to sign-in, or no scope): the user
    // is signed out, so nothing personal may stay on this device.
    if (res.type === "opaqueredirect" || (res.status === 200 && !scope)) return purgeUserData();
    if (res.status === 404 || res.status === 403 || res.status === 401) {
      const s = await getScope();
      if (s) await (await caches.open(userCacheName(s))).delete(cacheKey(url, route));
      return;
    }
  }
  if (!isStorable(info, route)) return;
  if (route === "nav-user") {
    await setScope(scope);
    if ((await getScope()) !== scope) return;
    const html = await res.clone().text();
    const copy = await withStoredAt(res, { [TITLE]: encodeURIComponent(titleOf(html)) });
    const name = userCacheName(scope);
    await (await caches.open(name)).put(cacheKey(url, route), copy);
    await trim(name, LIMITS.userEntries, LIMITS.userMaxAgeMs);
  } else {
    const copy = await withStoredAt(res);
    await (await caches.open(CACHE.public)).put(cacheKey(url, route), copy);
    await trim(CACHE.public, LIMITS.publicEntries, LIMITS.publicMaxAgeMs);
  }
}

/** The signed-in session as the browser sees it now (Chromium only; elsewhere unknown → undefined). */
async function cookieScope() {
  if (!self.cookieStore || !self.cookieStore.get) return undefined;
  try {
    const c = await self.cookieStore.get(SCOPE_COOKIE);
    return c && SCOPE_RE.test(c.value) ? c.value : null;
  } catch {
    return undefined;
  }
}

async function lookup(url, route) {
  await purging;
  let res;
  if (route === "nav-user") {
    const scope = await getScope();
    if (!scope) return null;
    const live = await cookieScope();
    if (live !== undefined && live !== scope) {
      await setScope(live);
      return null;
    }
    res = await (await caches.open(userCacheName(scope))).match(cacheKey(url, route));
    if (res && !isFresh(Number(res.headers.get(STORED_AT) || 0), Date.now(), LIMITS.userMaxAgeMs)) return null;
  } else {
    res = await (await caches.open(CACHE.public)).match(cacheKey(url, route));
    if (res && !isFresh(Number(res.headers.get(STORED_AT) || 0), Date.now(), LIMITS.publicMaxAgeMs)) return null;
  }
  return res || null;
}

const FALLBACK_HTML =
  '<!doctype html><html lang="en-NG"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  "<title>Offline · NutriLens</title><main><h1>You're offline</h1><p>Check your data or Wi-Fi, then reload this page.</p></main></html>";

async function offlineResponse(event) {
  const cached = await caches.match(OFFLINE_URL, { cacheName: CACHE.shell });
  if (event.resultingClientId) savedClients.set(event.resultingClientId, { offline: true, storedAt: 0, url: event.request.url });
  if (cached) return cached;
  return new Response(FALLBACK_HTML, {
    status: 503,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'" },
  });
}

function savedCopy(res, event) {
  const storedAt = Number(res.headers.get(STORED_AT) || 0);
  if (event.resultingClientId) savedClients.set(event.resultingClientId, { offline: false, storedAt });
  return res;
}

function timeout(ms) {
  return new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms));
}

async function navigate(event, route) {
  const req = event.request;
  const url = req.url;
  const network = (async () => {
    const pre = await event.preloadResponse;
    return pre || fetch(req);
  })();
  // Store (or purge) whatever the network says, even if a saved copy was shown first.
  // Any personal page names its session: a different one means someone else signed in, so the
  // previous session's saved results go (before the page even runs its own check).
  const settle = network
    .then((res) => {
      const scope = res.headers.get(SCOPE_HEADER);
      if (route === "nav-network") return scope && SCOPE_RE.test(scope) ? setScope(scope) : undefined;
      return store(url, res.clone(), route);
    })
    .catch(() => {});
  event.waitUntil(settle);

  if (route === "nav-network") {
    try {
      return await network;
    } catch {
      return offlineResponse(event);
    }
  }
  const cached = await lookup(url, route);
  try {
    // Streams straight through; storing happens on a clone in the background.
    return await (cached ? Promise.race([network, timeout(LIMITS.networkTimeoutMs)]) : network);
  } catch {
    const again = await lookup(url, route); // re-check: a purge may have run meanwhile
    if (again) return savedCopy(again, event);
    return offlineResponse(event);
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(CACHE.static);
  const hit = (await cache.match(req)) || (await caches.match(req, { cacheName: CACHE.shell }));
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && res.type === "basic") {
    await cache.put(req, res.clone());
    trimStatic().catch(() => {});
  }
  return res;
}

// ---- Queued consumption logs (shared with src/lib/log-queue.ts) --------------------------

function openQueue() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(QUEUE_DB, 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains(QUEUE_STORE)) db.createObjectStore(QUEUE_STORE, { keyPath: "clientId" }).createIndex("scope", "scope");
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function reqP(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** Deletes queued logs that don't belong to `keepScope` (all of them when null). */
async function clearQueue(keepScope) {
  let db;
  try {
    db = await openQueue();
  } catch {
    return;
  }
  try {
    const all = await reqP(db.transaction(QUEUE_STORE).objectStore(QUEUE_STORE).getAll());
    const tx = db.transaction(QUEUE_STORE, "readwrite");
    for (const rec of all) if (!keepScope || rec.scope !== keepScope) tx.objectStore(QUEUE_STORE).delete(rec.clientId);
    await new Promise((resolve) => {
      tx.oncomplete = resolve;
      tx.onerror = resolve;
      tx.onabort = resolve;
    });
  } finally {
    db.close();
  }
}

/** Background Sync replay. Only when the browser can tell us which session is signed in. */
async function replayQueue() {
  const scope = await cookieScope();
  if (!scope) return;
  const db = await openQueue();
  try {
    const recs = await reqP(db.transaction(QUEUE_STORE).objectStore(QUEUE_STORE).index("scope").getAll(scope));
    let networkDown = false;
    for (const rec of recs) {
      if (networkDown) break;
      let status = 0;
      try {
        const res = await fetch("/api/log", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(rec.entry),
        });
        status = res.status;
      } catch {
        networkDown = true;
        break;
      }
      // Sent (or permanently refused): remove. 401/403 = signed out, 408/429/5xx = try later.
      const done = (status >= 200 && status < 300) || (status >= 400 && status < 500 && [401, 403, 408, 429].indexOf(status) < 0);
      if (done) await reqP(db.transaction(QUEUE_STORE, "readwrite").objectStore(QUEUE_STORE).delete(rec.clientId));
    }
    const clientsList = await self.clients.matchAll({ type: "window" });
    for (const c of clientsList) c.postMessage({ type: "nl-log-queue-changed" });
    if (networkDown) throw new Error("offline"); // ask Background Sync to retry later
  } finally {
    db.close();
  }
}

// ---- Events ------------------------------------------------------------------------------

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const shell = await caches.open(CACHE.shell);
      await shell.addAll(SHELL_URLS.map((u) => new Request(u, { cache: "reload", credentials: "same-origin" })));
      // The offline page's own scripts, styles and fonts, so it renders with no network.
      const page = await shell.match(OFFLINE_URL);
      if (page) {
        const st = await caches.open(CACHE.static);
        await Promise.all(assetsIn(await page.clone().text()).map((a) => st.match(a).then((hit) => hit || st.add(a)).catch(() => {})));
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      if (self.registration.navigationPreload) await self.registration.navigationPreload.enable().catch(() => {});
      const scope = await getScope();
      await Promise.all(staleCaches(await caches.keys(), scope).map((n) => caches.delete(n)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const route = classify({ url: req.url, method: req.method, mode: req.mode }, self.location.origin);
  if (route === "bypass") return;
  if (route === "auth-mutation") {
    // Signing in, up or out: personal offline data from any previous session goes first.
    // The request itself continues to the network untouched.
    event.waitUntil(purgeUserData());
    return;
  }
  if (route === "static") {
    event.respondWith(cacheFirst(req).catch(() => fetch(req)));
    return;
  }
  event.respondWith(navigate(event, route));
});

self.addEventListener("message", (event) => {
  const data = event.data || {};
  const source = event.source;
  const reply = (msg) => event.ports && event.ports[0] && event.ports[0].postMessage(msg);
  if (data.type === "scope") {
    // Sent by every page on load: the scope cookie it can see (null = nobody signed in).
    event.waitUntil(setScope(data.scope || null).then(() => reply({ ok: true })));
  } else if (data.type === "purge") {
    event.waitUntil(purgeUserData().then(() => reply({ ok: true })));
  } else if (data.type === "page-status") {
    const s = source && source.id ? savedClients.get(source.id) : undefined;
    reply(s ? { saved: !s.offline, offline: !!s.offline, storedAt: s.storedAt, url: s.url || null } : { saved: false, offline: false });
  } else if (data.type === "list-saved") {
    // Saved results for the offline page, only for the session the asking page belongs to.
    event.waitUntil(
      (async () => {
        await purging;
        const scope = await getScope();
        if (!scope || data.scope !== scope) return reply({ items: [] });
        const cache = await caches.open(userCacheName(scope));
        const items = [];
        for (const r of await cache.keys()) {
          const res = await cache.match(r);
          const storedAt = Number((res && res.headers.get(STORED_AT)) || 0);
          if (!isFresh(storedAt, Date.now(), LIMITS.userMaxAgeMs)) continue;
          let title = "";
          try {
            title = decodeURIComponent((res && res.headers.get(TITLE)) || "");
          } catch {
            title = "";
          }
          items.push({ url: new URL(r.url).pathname, title, storedAt });
        }
        items.sort((a, b) => b.storedAt - a.storedAt);
        reply({ items });
      })(),
    );
  } else if (data.type === "replay-logs") {
    event.waitUntil(replayQueue().catch(() => {}));
  }
});

self.addEventListener("sync", (event) => {
  if (event.tag === SYNC_TAG) event.waitUntil(replayQueue());
});
