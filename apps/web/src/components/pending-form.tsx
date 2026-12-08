"use client";

import { useEffect, useRef, useState } from "react";
import s from "./ui.module.css";

/**
 * A plain POST form (works without JavaScript) that says it is working as soon as it is sent
 * (fix list 2026-11-28 P1-4: about half of first taps on a search result seemed to do nothing,
 * with no spinner and no error). A second tap while it is on its way is ignored; if nothing has
 * happened after a while, it says so and offers the direct link.
 */
export function PendingForm({
  action,
  className,
  children,
  fallbackHref,
  label,
}: {
  action: string;
  className?: string;
  children: React.ReactNode;
  /** Where to go if the request seems stuck (the product's result page). */
  fallbackHref?: string;
  /** What is being opened, for the status message. */
  label: string;
}) {
  const [state, setState] = useState<"idle" | "pending" | "slow">("idle");
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    // Coming back with the browser's back button restores the page as it was: start fresh.
    const reset = () => setState("idle");
    window.addEventListener("pageshow", reset);
    return () => {
      window.removeEventListener("pageshow", reset);
      window.clearTimeout(timer.current);
    };
  }, []);

  return (
    <form
      method="post"
      action={action}
      className={className}
      aria-busy={state !== "idle"}
      onSubmit={(e) => {
        if (state === "pending") {
          e.preventDefault();
          return;
        }
        setState("pending");
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setState("slow"), 8000);
      }}
    >
      {children}
      <span role="status" aria-live="polite" className={state === "idle" ? "visually-hidden" : s.note}>
        {state === "pending" ? `Opening ${label}…` : null}
        {state === "slow" ? (
          <>
            This is taking longer than usual. Tap again, or {fallbackHref ? <a href={fallbackHref}>open {label} directly</a> : "try again in a moment"}.
          </>
        ) : null}
      </span>
    </form>
  );
}
