"use client";

// Styled by .nl-error-page in globals.css: no CSS module here (Retest 1 P4-12).

/** Route-level error boundary. Never shows error details to users; the digest links to server logs. */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main id="main" className="nl-error-page">
      <h1>Something went wrong</h1>
      <p>Please try again. If it keeps happening, contact support{error.digest ? ` and quote ${error.digest}` : ""}.</p>
      <button type="button" onClick={reset}>
        Try again
      </button>
    </main>
  );
}
