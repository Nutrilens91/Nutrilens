/**
 * Fixed messages for ?m= / ?e= on the log, history and insights pages. The URL never carries
 * free text, so nothing typed is ever reflected into a page.
 */
const NOTICES: Record<string, string> = {
  logged: "Logged. See your totals in your food log.",
  log_updated: "Entry updated.",
  log_deleted: "Entry deleted.",
};

const ERRORS: Record<string, string> = {
  log_invalid: "Please check the amount and time. The time can't be in the future or more than a year ago.",
  rate_limited: "Too many changes. Please wait a few minutes and try again.",
};

export function logNotice(code: unknown): string | null {
  return typeof code === "string" ? (NOTICES[code] ?? null) : null;
}

export function logError(code: unknown): string | null {
  return typeof code === "string" ? (ERRORS[code] ?? null) : null;
}

/** Dates and times in Nigerian time, whatever the server's clock zone. */
export const WAT = "Africa/Lagos";

export function formatWhen(d: Date): string {
  return d.toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: WAT });
}

export function formatDay(d: Date): string {
  return d.toLocaleDateString("en-NG", { dateStyle: "medium", timeZone: WAT });
}
