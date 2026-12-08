/**
 * The one host pack pictures from Foodinfo may come from. Kept apart from the server code so
 * the proxy (CSP img-src), the import mapping and the page component share it.
 */
export const FOODINFO_IMAGE_ORIGIN = "https://assets.hellofoodinfo.com";

/** The link when it is on that host, else null: nothing else is ever stored or shown. */
export function foodinfoImageUrl(v: unknown): string | null {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s || s.length > 500) return null;
  try {
    const u = new URL(s);
    return u.origin === FOODINFO_IMAGE_ORIGIN && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}
