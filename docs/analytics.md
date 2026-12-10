# Analytics

Loophole P8 (analytics leaking health data). Code: [apps/web/src/server/analytics.ts](../apps/web/src/server/analytics.ts).
Shown on `/admin/launch` (last 7 and 30 days).

## What is stored

One table, `analytics_daily` (migration 0005): **(UTC day, event name, count)**. That is all.

- `track(event)` takes only the event name. There is no parameter for a user, session, IP
  address, cookie, user agent, product, barcode or result, so none can be attached by mistake.
- Event names must be in the fixed allow-list in `analytics.ts` and match `^[a-z0-9_.]{2,60}$`
  (also a database CHECK constraint). Nothing a person types can become an event name.
- Counting runs after the response is sent (`after()`) and swallows errors: analytics can never
  slow or break a request, and a failure logs nothing about the request.
- No third-party analytics script, pixel or SDK is loaded. Nothing leaves our database.

## What is never collected

- Health conditions, allergies, goals, or any result for a person (Suitable / Caution / Not
  suitable). Even daily counts of "not suitable" results could reveal health data in a small
  beta cohort, so no event is named after a result.
- Which products or barcodes were looked up. (`lookup_stats` and `lookup_misses` hold
  catalogue-level counts for the not-found gate; they are not linked to people either.)

## Events

| Event | Counted when |
| --- | --- |
| `scan.method.scan` / `photo` / `manual` / `search` / `recheck` | `POST /api/scans`, by how the person reached the product |
| `scan.lookup.hit` / `off_hit` / `miss` / `invalid` | Barcode found in our catalogue / found via Open Food Facts / not found / malformed |
| `scan.created` | A personal result was stored |
| `scan.guest_redirect` | Signed-out scan sent to the public product page |
| `scan.onboarding_redirect` | Signed-in person without a finished profile sent to onboarding |
| `scan.rate_limited` | Lookup refused by the rate limit |
| `guest_scan.lookup.hit` / `off_hit` / `miss` / `invalid`, `guest_scan.rate_limited` | Same, on the guest page `/browse/scan` |
| `search.off.shown` / `none` / `unavailable` | Open Food Facts name search (worldwide) ran because our catalogue had few matches: it found candidates / found none / was busy or not answering. |
| `signup.requested` / `signup.refused` / `signup.invite_refused` | Sign-up accepted / refused (validation, rate limit, CAPTCHA) / refused for a missing or wrong beta invite code |
| `onboarding.completed` | A person finished onboarding |
| `rec.served.ml` | A result's options were ordered by the recommender service ([recommender.md](recommender.md)). Counted when a result is computed, not on each cached view. |
| `rec.related_category` | A product with no option, near match or swap in its own category was shown the closest products from a related category. Counted when a result is computed. |
| `rec.fallback.timeout` / `invalid` / `error` | The service was asked and the rule order was used instead: it was too slow / its answer wasn't the set it was sent / it was down, refused or paused after repeated failures. |

## Not analytics: recommendation events

`rec_events` is a different thing and is **personal data**: what a person who opted in was shown
as options and what they did next. It is consented, owner-only, encrypted and deletable, and is
described in [recommender.md](recommender.md) and the DPIA. Nothing from it is counted here.

## Adding an event

Add it to `EVENTS` in `analytics.ts` **and** to the table above in the same change. Before
adding one, ask: could this count, for one day, reveal something about a specific person's
health? If yes, don't add it.

## Retention

Daily counters are not personal data. They are kept indefinitely; delete rows older than
24 months if the table grows.
