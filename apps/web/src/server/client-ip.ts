/**
 * Which address a request came from, for per-IP rate limits (findings F-02, F-03). Pure, unit-tested.
 *
 * X-Forwarded-For is a list the client can start: "<anything the client wrote>, <hop 1>, <hop 2>".
 * Each trusted proxy appends the address it saw, so the trustworthy entry is the one our own
 * edge added: `hops` from the right. The leftmost entry is never used.
 */

export type ProxyMode = "none" | "xff" | "vercel";

export interface ProxyConfig {
  mode: ProxyMode;
  /** How many of our own proxies append to X-Forwarded-For (1 = a single edge proxy). */
  hops: number;
}

/** `TRUST_PROXY=1` (with `TRUST_PROXY_HOPS`), or Vercel's own header on Vercel. */
export function proxyConfigFrom(env: Record<string, string | undefined>): ProxyConfig {
  const hops = Number.parseInt(env.TRUST_PROXY_HOPS ?? "1", 10);
  const safeHops = Number.isFinite(hops) && hops >= 1 && hops <= 10 ? hops : 1;
  if (env.VERCEL === "1") return { mode: "vercel", hops: safeHops };
  if (env.TRUST_PROXY === "1") return { mode: "xff", hops: safeHops };
  return { mode: "none", hops: safeHops };
}

const clean = (v: string | null | undefined) => (v ?? "").trim().slice(0, 64);

export function pickClientIp(get: (name: string) => string | null, cfg: ProxyConfig): string {
  if (cfg.mode === "none") return "direct";
  if (cfg.mode === "vercel") {
    // Set by Vercel's edge and not forwardable by the client.
    const v = clean(get("x-vercel-forwarded-for")?.split(",")[0]) || clean(get("x-real-ip"));
    if (v) return v;
  }
  const list = (get("x-forwarded-for") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!list.length) return "unknown";
  // Fewer entries than proxies: the request didn't pass through all of them; take the first we have.
  return clean(list[Math.max(0, list.length - cfg.hops)]) || "unknown";
}
