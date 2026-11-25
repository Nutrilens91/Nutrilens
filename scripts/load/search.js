// Product search /browse?q=… (guest search; same query code as the signed-in /search).
//   k6 run -e BASE_URL=… -e PRODUCTION_HOST=… scripts/load/search.js
import http from "k6/http";
import { check, sleep } from "k6";
import { baseUrl, COMMON_THRESHOLDS, list, pick } from "./lib.js";

const BASE = baseUrl();
// Mix of exact, partial, misspelt (fuzzy path) and no-result queries.
const TERMS = list("SEARCH_TERMS", "noodles,indomie,biscuit,biscit,milk,peak,malt,juice,sardine,zzzzqx");

export const options = {
  scenarios: {
    search: {
      executor: "ramping-arrival-rate",
      startRate: 2,
      timeUnit: "1s",
      preAllocatedVUs: 30,
      maxVUs: 150,
      stages: [
        { target: 20, duration: "2m" },
        { target: 20, duration: "5m" },
        { target: 0, duration: "1m" },
      ],
    },
  },
  thresholds: {
    ...COMMON_THRESHOLDS,
    "http_req_duration{page:search}": ["p(95)<800", "p(99)<2000"],
  },
};

export default function () {
  const res = http.get(`${BASE}/browse?q=${encodeURIComponent(pick(TERMS))}`, { tags: { page: "search" } });
  check(res, { "200": (r) => r.status === 200 });
  sleep(1 + Math.random() * 2);
}
