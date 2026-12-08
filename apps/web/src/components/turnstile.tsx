import { headers } from "next/headers";
import Script from "next/script";

/**
 * Cloudflare Turnstile bot check (loophole W10). Renders nothing when no site key is set
 * (local development, or a deployment that relies on the rate limits alone).
 * The script gets the request's CSP nonce; the CSP allows its iframe.
 */
export async function Turnstile() {
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  if (!siteKey) return null;
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <>
      <Script src="https://challenges.cloudflare.com/turnstile/v0/api.js" strategy="afterInteractive" nonce={nonce} async defer />
      <div className="cf-turnstile" data-sitekey={siteKey} data-theme="light" />
    </>
  );
}
