"use client";

import Link from "next/link";

/**
 * "Compare the two" on an option. With an impression id (only present when the person opted in
 * to recommendation events) it also tells the server the comparison was opened; the link works
 * the same without it, and without JavaScript.
 */
export function CompareLink({ href, impressionId, candidateId, children }: { href: string; impressionId?: string; candidateId: string; children: React.ReactNode }) {
  const note = () => {
    if (!impressionId) return;
    try {
      const body = new Blob([JSON.stringify({ impressionId, candidateId, event: "compared" })], { type: "application/json" });
      navigator.sendBeacon("/api/rec-events", body);
    } catch {
      /* never in the way of the link */
    }
  };
  return (
    <Link href={href} onClick={note}>
      {children}
    </Link>
  );
}
