// Shared helpers for the NutriLens k6 scripts (scripts/load/README.md). k6 runs this as an ES
// module; it is not part of the app build.
import { fail } from "k6";

/** Base URL of the STAGING server. Refuses anything that looks like production. */
export function baseUrl() {
  const base = (__ENV.BASE_URL || "").replace(/\/+$/, "");
  if (!base) fail("Set BASE_URL to the staging server, e.g. BASE_URL=https://staging.example.ng");
  const prod = (__ENV.PRODUCTION_HOST || "").trim();
  if (!prod) fail("Set PRODUCTION_HOST (the production host name) so the script can refuse to run against it.");
  if (base.includes(prod)) fail("Refusing to load-test production. Use staging.");
  return base;
}

export function list(name, fallback) {
  const v = (__ENV[name] || fallback || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!v.length) fail(`Set ${name} (comma-separated).`);
  return v;
}

export const pick = (a) => a[Math.floor(Math.random() * a.length)];

/** A random, valid EAN-13 in the 200-299 "in-store" range, so it is never a real product. */
export function missBarcode() {
  const d = [2, Math.floor(Math.random() * 10)];
  while (d.length < 12) d.push(Math.floor(Math.random() * 10));
  const sum = d.reduce((s, x, i) => s + x * (i % 2 ? 3 : 1), 0);
  d.push((10 - (sum % 10)) % 10);
  return d.join("");
}

/**
 * Load tests come from a few machines, and lookups are limited to 120 per minute per IP. Keep
 * the arrival rate per load generator under that, or treat "rate limited" as its own outcome
 * (counted, not an error) as these scripts do.
 */
export const LOOKUP_LIMIT_PER_IP_PER_MIN = 120;

/** Thresholds shared by all scripts. Server-side times: see README for how they map to 3G. */
export const COMMON_THRESHOLDS = {
  http_req_failed: ["rate<0.01"],
  checks: ["rate>0.99"],
};
