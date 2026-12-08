/** Strip secrets and personal data from request info before it is logged or reported. */

const DROP_HEADERS = new Set(["cookie", "authorization", "x-nonce", "content-security-policy", "proxy-authorization", "set-cookie"]);
const KEEP_HEADERS = new Set(["user-agent", "accept-language", "referer", "x-forwarded-for", "x-request-id", "x-vercel-id"]);

export function redactPath(path: string): string {
  const q = path.indexOf("?");
  // Query strings may carry search terms or tokens; keep only the parameter names.
  if (q === -1) return path;
  const params = new URLSearchParams(path.slice(q + 1));
  const names = [...new Set(params.keys())].map((k) => `${k}=…`).join("&");
  return `${path.slice(0, q)}?${names}`;
}

export function redactRequest(req: { path: string; method: string; headers: Record<string, string | string[] | undefined> }) {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    const key = k.toLowerCase();
    if (DROP_HEADERS.has(key) || !KEEP_HEADERS.has(key)) continue;
    if (v === undefined) continue;
    let value = Array.isArray(v) ? v.join(", ") : v;
    if (key === "x-forwarded-for") value = value.split(",")[0]!.trim().replace(/\.\d+$/, ".0"); // truncate IP
    // The referer of a reset or confirm page carries its token in the query string.
    if (key === "referer") value = redactPath(value);
    headers[key] = value.slice(0, 300);
  }
  return { method: req.method, path: redactPath(req.path), headers };
}

/**
 * An error message that is safe to log. Database drivers put the query parameters in the
 * message ("Failed query: … params: amaka@example.com,…"), and those can be personal data.
 */
export function redactErrorMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.replace(/\s*params:[\s\S]*$/i, "\nparams: [redacted]").slice(0, 2000);
}

/** One error line for the server log, with the message made safe by redactErrorMessage(). */
export function logError(context: string, e: unknown): void {
  console.error(JSON.stringify({ level: "error", at: new Date().toISOString(), message: `${context}: ${redactErrorMessage(e)}` }));
}
