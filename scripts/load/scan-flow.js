// Signed-in scan flow: home → POST /api/scans (assess + store an encrypted snapshot) → result page.
// This is the heaviest path (rules engine, encryption, writes). Every iteration creates a scan row,
// so run it on staging only, with dedicated load-test accounts.
//
//   k6 run -e BASE_URL=… -e PRODUCTION_HOST=… -e SESSION_COOKIES=<v1>,<v2> -e PRODUCT_IDS=noodles,… scripts/load/scan-flow.js
//
// SESSION_COOKIES: values of the session cookie (__Host-nl_session on https) for onboarded test
// accounts with health needs set, copied from a browser after signing in. Use several accounts:
// per-account limits apply. Sessions last 14 days.
import http from "k6/http";
import { check, sleep } from "k6";
import { baseUrl, COMMON_THRESHOLDS, list, pick } from "./lib.js";

const BASE = baseUrl();
const COOKIES = list("SESSION_COOKIES");
const IDS = list("PRODUCT_IDS");
const COOKIE_NAME = BASE.startsWith("https://") ? "__Host-nl_session" : "nl_session";

export const options = {
  scenarios: {
    shoppers: {
      executor: "ramping-vus",
      stages: [
        { target: 20, duration: "2m" },
        { target: 20, duration: "5m" },
        { target: 0, duration: "1m" },
      ],
    },
  },
  thresholds: {
    ...COMMON_THRESHOLDS,
    "http_req_duration{step:assess}": ["p(95)<1200", "p(99)<2500"],
    "http_req_duration{step:result}": ["p(95)<700"],
    "http_req_duration{step:home}": ["p(95)<700"],
  },
};

export default function () {
  const jar = http.cookieJar();
  jar.set(BASE, COOKIE_NAME, COOKIES[(__VU - 1) % COOKIES.length]);

  const home = http.get(`${BASE}/home`, { redirects: 0, tags: { step: "home" } });
  check(home, { "home 200 (session valid)": (r) => r.status === 200 });

  // Route handlers check Origin (CSRF, W8), as a browser would send it.
  const res = http.post(`${BASE}/api/scans`, JSON.stringify({ productId: pick(IDS), method: "search" }), {
    headers: { "Content-Type": "application/json", Origin: BASE },
    tags: { step: "assess" },
  });
  const ok = check(res, { "scan stored": (r) => r.status === 200 && /^\/scans\//.test((r.json() || {}).url || "") });
  if (ok) {
    const result = http.get(`${BASE}${res.json().url}`, { tags: { step: "result" } });
    check(result, { "result 200": (r) => r.status === 200 });
  }
  sleep(3 + Math.random() * 4);
}
