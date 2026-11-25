"use client";

import "./globals.css";
// Styled by .nl-error-page in globals.css: no CSS module here (Retest 1 P4-12).

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en-NG">
      <body>
        <main id="main" className="nl-error-page">
          <h1>NutriLens is having trouble</h1>
          <p>Please try again in a moment{error.digest ? ` (reference ${error.digest})` : ""}.</p>
          <button type="button" onClick={reset}>
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
