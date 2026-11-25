// Barcode lookup on the guest page /browse/scan?barcode=…: found (redirect to /p/…) and not found.
// Run with Open Food Facts disabled on staging (OFF_DISABLED=1) so we measure our own lookup,
// not theirs, and don't send them load.
//   k6 run -e BASE_URL=… -e PRODUCTION_HOST=… -e HIT_BARCODES=5012345678900,… scripts/load/lookup.js
import http from "k6/http";
import { check, sleep } from "k6";
import { Counter } from "k6/metrics";
import { baseUrl, COMMON_THRESHOLDS, list, missBarcode, pick } from "./lib.js";

const BASE = baseUrl();
const HITS = list("HIT_BARCODES");
const rateLimited = new Counter("lookup_rate_limited");

export const options = {
  scenarios: {
    hit: {
      executor: "constant-arrival-rate",
      exec: "hit",
      rate: 1,
      timeUnit: "1s",
      duration: "5m",
      preAllocatedVUs: 10,
    },
    miss: {
      executor: "constant-arrival-rate",
      exec: "miss",
      rate: 0.5,
      timeUnit: "1s",
      duration: "5m",
      preAllocatedVUs: 10,
    },
  },
  thresholds: {
    ...COMMON_THRESHOLDS,
    "http_req_duration{lookup:hit}": ["p(95)<500"],
    "http_req_duration{lookup:miss}": ["p(95)<500"],
  },
};

function limited(res) {
  const yes = (res.body || "").includes("Too many lookups");
  if (yes) rateLimited.add(1);
  return yes;
}

export function hit() {
  // Don't follow the redirect: we time the lookup itself, the product page has its own script.
  const res = http.get(`${BASE}/browse/scan?barcode=${pick(HITS)}`, { redirects: 0, tags: { lookup: "hit" } });
  if (limited(res)) return;
  check(res, { "found → redirect to /p/": (r) => (r.status === 303 || r.status === 307 || r.status === 308) && String(r.headers.Location || "").includes("/p/") });
  sleep(0.2);
}

export function miss() {
  const res = http.get(`${BASE}/browse/scan?barcode=${missBarcode()}`, { redirects: 0, tags: { lookup: "miss" } });
  if (limited(res)) return;
  check(res, { "not found page": (r) => r.status === 200 });
  sleep(0.2);
}
