"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Re-renders the page every few seconds while something is processing (stops after ~2 minutes). */
export function AutoRefresh({ everyMs = 3000, maxTimes = 40 }: { everyMs?: number; maxTimes?: number }) {
  const router = useRouter();
  useEffect(() => {
    let n = 0;
    const t = window.setInterval(() => {
      n += 1;
      if (n > maxTimes) window.clearInterval(t);
      else router.refresh();
    }, everyMs);
    return () => window.clearInterval(t);
  }, [router, everyMs, maxTimes]);
  return null;
}
