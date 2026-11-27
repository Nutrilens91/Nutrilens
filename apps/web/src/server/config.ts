import "server-only";
import { proxyConfigFrom } from "./client-ip";
import { parseKeyring, type Keyring } from "./crypto";

/**
 * Server configuration. Secrets are read lazily (at runtime, not build time) and the server
 * refuses to run in production without them.
 */

const isProd = process.env.NODE_ENV === "production";
const secureCookie = isProd && process.env.NUTRILENS_INSECURE_COOKIE !== "1";

function required(name: string, devFallback: string, check: (v: string) => boolean = (v) => v.length > 0): string {
  const v = process.env[name];
  if (v && check(v)) return v;
  if (isProd) throw new Error(`${name} is required in production (see README → Environment variables)`);
  return devFallback;
}

/**
 * The e2e flag relaxes production checks (outbox instead of email, no CAPTCHA). It is only
 * honoured when the app's own URL is a loopback address, so setting it on a real deployment
 * does nothing.
 */
function e2eMode(): boolean {
  if (process.env.NUTRILENS_E2E !== "1") return false;
  try {
    const host = new URL(process.env.APP_URL ?? "").hostname;
    return host === "127.0.0.1" || host === "localhost" || host === "[::1]";
  } catch {
    return false;
  }
}

let keyring: Keyring | null = null;
const memo = new Map<string, string>();
function lazy(name: string, devFallback: string, check?: (v: string) => boolean): string {
  let v = memo.get(name);
  if (v === undefined) {
    v = required(name, devFallback, check);
    memo.set(name, v);
  }
  return v;
}

export const config = {
  isProd,

  /** Signs session cookies. */
  get sessionSecret(): string {
    return lazy("SESSION_SECRET", "dev-only-insecure-secret-change-me-0000", (v) => v.length >= 32);
  },
  /**
   * Encrypts health profiles, stored results and MFA secrets (AES-256-GCM). HEALTH_DATA_KEYS
   * ("k2:<base64>,k1:<base64>", first one writes) and/or HEALTH_DATA_KEY (k1). See the key-rotation runbook.
   */
  get dataKey(): Keyring {
    if (!keyring) {
      const ring = process.env.HEALTH_DATA_KEYS;
      // Dev fallback only when neither is set; in production that's an error.
      const legacy = ring ? process.env.HEALTH_DATA_KEY : lazy("HEALTH_DATA_KEY", "ZGV2LW9ubHktaW5zZWN1cmUtZGF0YS1rZXktMDAwMDA=", (v) => Buffer.from(v, "base64").length === 32);
      keyring = parseKeyring(ring, legacy);
    }
    return keyring;
  },
  /** Public base URL used in emailed links (never taken from the request Host header). */
  get appUrl(): string {
    return lazy("APP_URL", "http://localhost:3000", (v) => /^https?:\/\/[^/]+$/.test(v)).replace(/\/$/, "");
  },

  /** Postgres in production; PGlite (embedded) when unset. */
  databaseUrl: process.env.DATABASE_URL,
  databaseDir: process.env.DATABASE_DIR ?? ".data/dev",

  sessionCookie: secureCookie ? "__Host-nl_session" : "nl_session",
  cookieSecure: secureCookie,
  sessionTtlSec: 60 * 60 * 24 * 14,
  /** Admin/reviewer sessions must re-verify MFA after this long. */
  mfaTtlSec: 60 * 60 * 12,

  /** How to find the client IP: behind our own proxy (TRUST_PROXY=1, TRUST_PROXY_HOPS), on Vercel, or not at all. */
  proxy: proxyConfigFrom(process.env),

  /**
   * Temporary direct sign-up while email delivery and Turnstile aren't set up: the sign-up form
   * takes email + password, creates the account at once and signs in. No CAPTCHA, no emailed
   * link. It tells people when an email is already registered (gives up W11 for sign-up) and
   * the email stays unverified. On unless SIMPLE_AUTH=0; set SIMPLE_AUTH=0 once RESEND_API_KEY
   * and the Turnstile keys are in place to get the full confirm-by-email flow back.
   */
  simpleAuth: process.env.SIMPLE_AUTH !== "0",

  turnstile: {
    siteKey: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "",
    secretKey: process.env.TURNSTILE_SECRET_KEY ?? "",
  },
  email: {
    /** Resend when RESEND_API_KEY is set; otherwise messages go to the outbox (dev). */
    resendKey: process.env.RESEND_API_KEY ?? "",
    from: process.env.EMAIL_FROM ?? "NutriLens <no-reply@nutrilens.example>",
  },
  sms: {
    termiiKey: process.env.TERMII_API_KEY ?? "",
    senderId: process.env.TERMII_SENDER_ID ?? "NutriLens",
    /** Hard daily cap across all users (loophole W10: SMS cost abuse). */
    dailyCap: Number(process.env.SMS_DAILY_CAP ?? 500),
  },
  /** Dev/e2e: also append outgoing messages to this JSONL file. */
  outboxFile: process.env.OUTBOX_FILE ?? "",
  /** e2e only: allows the production build to run with the outbox and without Turnstile. */
  e2e: e2eMode(),
  /** e2e only: these emails (comma-separated) become admins when their accounts are created. */
  e2eAdminEmails: e2eMode()
    ? (process.env.NUTRILENS_E2E_ADMIN_EMAIL ?? "")
        .toLowerCase()
        .split(",")
        .map((e) => e.trim())
        .filter(Boolean)
    : [],

  consentPolicyVersion: "2026-11-v1",

  /** Open Food Facts lookups for barcodes not in our catalogue (F7, D4). */
  off: {
    enabled: process.env.OFF_DISABLED !== "1",
    baseUrl: (process.env.OFF_BASE_URL ?? "https://world.openfoodfacts.org").replace(/\/$/, ""),
    /** Don't ask OFF again about a barcode it didn't have for this long. */
    missTtlSec: 60 * 60 * 24,
    /**
     * Name search (Search-a-licious), used when our catalogue has few matches. Worldwide:
     * no country filter, so imported and foreign products are found too.
     */
    searchUrl: (process.env.OFF_SEARCH_URL ?? "https://search.openfoodfacts.org").replace(/\/$/, ""),
    /** Whole-app budget, to stay polite to OFF's shared search service. (e2e talks to a local stand-in.) */
    searchPerMinute: e2eMode() ? 10_000 : 10,
    /** Per IP, so one person typing can't use up the whole budget. */
    searchPerIpPerMinute: e2eMode() ? 10_000 : 4,
    /** Answers (including "nothing found") are reused for this long. */
    searchCacheSec: 60 * 60 * 6,
  },
  /** Demo catalogue for local development and tests only; never in production. */
  seedDemo: !isProd || e2eMode(),
  /**
   * Demo products are visible (searched, compared, offered) only in automated tests (fix plan
   * P0-06): a local dev server hides them like production does. SHOW_DEMO_PRODUCTS=1 to see them.
   */
  showDemo: process.env.NODE_ENV === "test" || e2eMode() || process.env.SHOW_DEMO_PRODUCTS === "1",
  /**
   * Four-eyes rule for safety-relevant catalogue changes (A2). On by default. A solo team sets
   * REQUIRE_SECOND_REVIEW=0: an admin may then approve their own change with a reason, recorded
   * in the audit log and shown as "Self-approved" (pending issues after Retest 4, F1).
   */
  requireSecondReview: !/^(0|off|false|no)$/i.test(process.env.REQUIRE_SECOND_REVIEW ?? ""),

  /** Photo storage (S3): a private bucket in production (S3 or Cloudflare R2); a local folder otherwise. */
  storage: {
    driver: (process.env.STORAGE_DRIVER === "s3" ? "s3" : "local") as "s3" | "local",
    localDir: process.env.UPLOAD_DIR ?? ".data/dev-uploads",
    bucket: process.env.S3_BUCKET ?? "",
    region: process.env.S3_REGION ?? "auto",
    endpoint: process.env.S3_ENDPOINT ?? "",
    accessKeyId: process.env.S3_ACCESS_KEY_ID ?? "",
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? "",
    /**
     * Origin browsers upload photos to (presigned PUT), e.g. https://<bucket>.s3.<region>.amazonaws.com.
     * Added to the CSP's connect-src. The bucket needs a CORS rule allowing PUT from APP_URL.
     */
    uploadOrigin: process.env.S3_UPLOAD_ORIGIN ?? "",
  },
  /**
   * Direct-to-storage photo uploads: the browser PUTs each photo into quarantine/ in the private
   * bucket with a signed, single-use ticket; the app never receives photo bytes in a request.
   */
  uploads: {
    /** How long a ticket (and its presigned URL) is valid. */
    ttlSeconds: 600,
    /** Tickets per account per day (each photo is one ticket). */
    perUserPerDay: Number(process.env.UPLOADS_DAILY_LIMIT ?? 60),
    /** Tickets per IP address per hour. */
    perIpPerHour: 120,
  },
  /** Reading label text from photos: "anthropic" (Claude vision), "fixture" (tests) or "none" (type it in). */
  ocrProvider: (["anthropic", "fixture"].includes(process.env.OCR_PROVIDER ?? "") ? process.env.OCR_PROVIDER : "none") as "anthropic" | "fixture" | "none",
  /** Run the background job loop inside the web server (default). Set JOBS_INLINE=0 when a separate worker runs it. */
  jobsInline: process.env.JOBS_INLINE !== "0",
  submissions: {
    /** S1: per-day limit for a submitter in good standing; lowered for a poor approval record. */
    dailyLimit: Number(process.env.SUBMISSIONS_DAILY_LIMIT ?? 10),
    maxPhotoBytes: 10 * 1024 * 1024,
    /** Claim/lock lifetime for a reviewer (S4). */
    claimMinutes: 30,
    /** Photos of rejected or withdrawn submissions are deleted after this many days. */
    photoRetentionDays: 30,
  },
} as const;

/** Production refuses to start without real delivery and bot protection. */
export function assertProductionReady(): void {
  if (!isProd || config.e2e) return;
  // Direct sign-up (SIMPLE_AUTH) runs without email delivery and Turnstile for now.
  const needsProviders = !config.simpleAuth;
  const missing = [
    needsProviders && !config.email.resendKey && "RESEND_API_KEY",
    needsProviders && !config.turnstile.secretKey && "TURNSTILE_SECRET_KEY",
    needsProviders && !config.turnstile.siteKey && "NEXT_PUBLIC_TURNSTILE_SITE_KEY",
    !config.databaseUrl && "DATABASE_URL",
    // Server disks are temporary on most hosts: photos must go to object storage.
    config.storage.driver !== "s3" && "STORAGE_DRIVER=s3",
    config.storage.driver === "s3" && !config.storage.bucket && "S3_BUCKET",
    config.storage.driver === "s3" && !/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(config.storage.uploadOrigin) && "S3_UPLOAD_ORIGIN (https origin of the bucket)",
    // F-02: an unset value silently makes every visitor share one rate-limit bucket. Choose explicitly.
    process.env.VERCEL !== "1" && !["0", "1"].includes(process.env.TRUST_PROXY ?? "") && "TRUST_PROXY=0|1",
  ].filter(Boolean);
  if (missing.length) throw new Error(`Missing production configuration: ${missing.join(", ")}`);
}
