# 0003: Offline cache for a health app

Status: accepted (Phase 7, 2026-11-17). Loopholes W1 (caching personal pages), W6 (offline logs).

## Context

The plan requires the app to "work offline for recent items" and to queue consumption logs
when there is no signal. NutriLens results are health data: a result page says, for example,
that a product is "Not suitable" because of a named allergy. Phones in our market are often
shared. Anything we keep on the device must therefore be:

- readable only by the person who was signed in when it was saved;
- gone after sign-out, "sign out everywhere", or a different person signing in;
- small and short-lived.

## Decision

A hand-written service worker, [public/sw.js](../../apps/web/public/sw.js), with its rules mirrored
in a pure, unit-tested module, [src/lib/sw-policy.ts](../../apps/web/src/lib/sw-policy.ts).
`sw-policy.test.ts` loads `sw.js` and checks both give the same answer for a table of requests,
and that every page the worker stores is also public according to `route-policy.ts` (fail closed).

### What is stored

| Cache | Contents | Rule |
| --- | --- | --- |
| `nl-shell-<version>` | `/offline` page, icons, manifest | Precached on install; replaced on each worker version |
| `nl-static` | `/_next/static/*` (content-hashed) | Cache first; trimmed to 250 entries |
| `nl-public-<version>` | Public pages: `/`, `/browse`, `/p/*`, `/help`, `/about`, `/privacy`, `/terms`, `/disclosure` | Network first; saved copy shown offline; 40 entries, 7 days |
| `nl-user-<scope>` | The person's recently opened results, `/scans/<uuid>` only | Network first; 20 entries, 7 days |
| IndexedDB `nutrilens-offline/logs` | Queued consumption-log entries | Tagged with the same scope; sent only while that scope is signed in |

Never stored: `/api/*`, `/admin*`, `/dev*`, sign-in/up, email-check, password reset, MFA,
onboarding, and every other personal page (home, history, insights, profile, notifications).
Those are network only and fall back to `/offline`.

### The scope

The proxy ([src/proxy.ts](../../apps/web/src/proxy.ts)) sends, on personal responses only, a
**scope**: the first 18 bytes of SHA-256(`"nl-offline-scope\0" + session token`), as a header
(`x-nl-scope`) and a readable cookie (`nl_scope`). The scope is one-way: it cannot be turned back
into the session token, and on its own it identifies no one. It changes with every new session.
Public pages never get it, so they stay identical for everyone (W2).

### Three independent ways the personal data is wiped

1. **Client, before sign-out.** [sw-register.tsx](../../apps/web/src/components/sw-register.tsx)
   intercepts the sign-out forms, tries to send queued logs (up to 3 s), then tells the worker to
   delete `nl-user-*` and clears the IndexedDB queue, then submits the form.
2. **Worker, on any auth change.** Any non-GET to `/api/auth/*` (sign-in, sign-up, sign-out),
   a response with a different scope, or a personal page with no scope makes the worker
   delete every `nl-user-*` cache that isn't the current scope.
3. **Server, on sign-out.** Both sign-out routes reply with
   `Clear-Site-Data: "cache", "storage"` and delete the scope cookie
   ([offline-signal.ts](../../apps/web/src/app/api/auth/offline-signal.ts)). This clears Cache
   Storage, IndexedDB and the worker registration even if JavaScript or the worker never ran.

"Sign out everywhere" revokes all sessions on the server. Other devices lose their saved results
the next time they open any page (layer 2: no valid session means no scope). Until then they hold
only copies that person already had, at most 7 days old.

## Alternatives rejected

- **Workbox / next-pwa:** new dependencies; generated rules are harder to audit against our
  privacy rules.
- **Cache every personal page:** too much health data at rest on shared phones.
- **Key caches by user id:** a second person on the same account would be fine, but a stale user
  id survives a revoked session; the session-derived scope does not.
- **Encrypting the cache:** the key would have to live on the same device; it adds complexity
  without protecting against the realistic threat (someone else using the unlocked phone after
  sign-out), which deletion handles.

## Consequences

- Offline, a person sees results they opened in the last 7 days on that session, and a clear
  "saved copy" banner. Everything else shows `/offline`.
- Bump `SW_VERSION` in both `sw.js` and `sw-policy.ts` when the rules change.
- Safari may evict storage after 7 days without use; that only removes data, never leaks it.
- Residual risk: until sign-out, anyone holding the unlocked phone can see saved results. This is
  no worse than the open browser tab. The privacy policy should say so before launch.
