/** History's tabs, in the order they are shown. Pure, unit-tested. */
export type HistoryTab = "scans" | "viewed" | "saved";
export const HISTORY_TABS: readonly HistoryTab[] = ["scans", "viewed", "saved"];

/** The tab named in ?tab=, or null when none (or an unknown one) was asked for. */
export function historyTabParam(input: unknown): HistoryTab | null {
  return typeof input === "string" && (HISTORY_TABS as readonly string[]).includes(input) ? (input as HistoryTab) : null;
}

/**
 * With no tab asked for, open the first tab that has anything in it (UX audit 2026-11-28: people
 * who only search opened History on an empty Scans tab). All empty: Scans, which explains how
 * to start.
 */
export function defaultHistoryTab(has: Record<HistoryTab, boolean>): HistoryTab {
  return HISTORY_TABS.find((t) => has[t]) ?? "scans";
}
