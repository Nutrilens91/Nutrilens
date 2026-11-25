import type { Instrumentation } from "next";
import { redactErrorMessage, redactRequest } from "./server/redact";

/**
 * Opens the database when the server starts (and, for the embedded dev/e2e database,
 * migrates and seeds it), so the first visitor doesn't wait for it.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  try {
    const { getDb } = await import("./server/db");
    await getDb();
    const { config } = await import("./server/config");
    if (config.jobsInline) (await import("./server/worker")).startWorker();
  } catch (e) {
    // Don't crash the boot: requests will retry and report the error properly.
    console.error(JSON.stringify({ level: "error", at: new Date().toISOString(), message: `database warm-up failed: ${redactErrorMessage(e)}` }));
  }
}

/**
 * Server error reporting.
 * Phase 1: one structured JSON line per error on stderr (collected by the host's log drain).
 * When an error-monitoring vendor is chosen, forward the same redacted record here.
 * Health data, cookies and auth headers are never included (loophole P8).
 */
export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  const e = err instanceof Error ? err : new Error(String(err));
  const digest = typeof err === "object" && err !== null && "digest" in err ? String((err as { digest: unknown }).digest) : undefined;
  console.error(
    JSON.stringify({
      level: "error",
      at: new Date().toISOString(),
      message: redactErrorMessage(e),
      digest,
      // Frames only: the first lines of a stack repeat the (unredacted) message.
      stack: e.stack?.split("\n").filter((l) => /^\s+at /.test(l)).slice(0, 8).join("\n"),
      request: redactRequest(request),
      context,
    }),
  );
};
