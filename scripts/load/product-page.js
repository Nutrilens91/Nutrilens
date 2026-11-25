// Public product page /p/<id> (the most-viewed page; shared links and guest scans land here).
//   k6 run -e BASE_URL=https://staging… -e PRODUCTION_HOST=… -e PRODUCT_IDS=noodles,biscuits scripts/load/product-page.js
import http from "k6/http";
import { check, sleep } from "k6";
import { baseUrl, COMMON_THRESHOLDS, list, pick } from "./lib.js";

const BASE = baseUrl();
const IDS = list("PRODUCT_IDS");

export const options = {
  scenarios: {
    browse: {
      executor: "ramping-arrival-rate",
      startRate: 5,
      timeUnit: "1s",
      preAllocatedVUs: 50,
      maxVUs: 200,
      stages: [
        { target: 30, duration: "2m" },
        { target: 30, duration: "5m" },
        { target: 0, duration: "1m" },
      ],
    },
  },
  thresholds: {
    ...COMMON_THRESHOLDS,
    "http_req_duration{page:product}": ["p(95)<600", "p(99)<1500"],
  },
};

export default function () {
  const res = http.get(`${BASE}/p/${pick(IDS)}`, { tags: { page: "product" } });
  check(res, {
    "200": (r) => r.status === 200,
    "has a rating": (r) => (r.body || "").includes("General rating"),
    "public cache rules (no Set-Cookie)": (r) => !r.headers["Set-Cookie"],
  });
  sleep(Math.random());
}
