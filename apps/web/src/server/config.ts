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
   * How people sign up.
   * - Confirm by email (simpleAuth false): the form takes the email only, a link is emailed and
   *   the account is created, with the password chosen there, when the link is opened.
   * - Direct (simpleAuth true): email + password, account created at once and signed in. No
   *   emailed link, so the email stays unverified, and it tells people when an email is already
   *   registered (gives up W11 for sign-up).
   * Setting RESEND_API_KEY switches to confirm by email. SIMPLE_AUTH=0 / SIMPLE_AUTH=1 force
   * one or the other (locally, SIMPLE_AUTH=0 sends the link to the dev outbox).
   */
  simpleAuth: process.env.SIMPLE_AUTH === "1" || (process.env.SIMPLE_AUTH !== "0" && !process.env.RESEND_API_KEY),

  turnstile: {
    siteKey: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "",
    secretKey: process.env.TURNSTILE_SECRET_KEY ?? "",
  },
  email: {
    /** Resend when RESEND_API_KEY is set; otherwise messages go to the outbox (dev). */
    resendKey: process.env.RESEND_API_KEY ?? "",
    from: process.env.EMAIL_FROM ?? "NutriLens <no-reply@nutrilens.example>",
    /** Where replies go (e.g. a support inbox), since EMAIL_FROM is usually a no-reply address. Optional. */
    replyTo: process.env.EMAIL_REPLY_TO ?? "",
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

  /**
   * LIBRARY_ONLY=1 (owner's decision, 2026-12-29): the catalogue is the reviewed library and
   * nothing else. A product it doesn't hold is never fetched from Open Food Facts or Foodinfo and
   * stored on the spot: the shopper is asked to send it in, and staff review it before it joins.
   * Staff can still import one by hand (/admin/off). Read at call time, so a test can switch it.
   */
  get libraryOnly(): boolean {
    return process.env.LIBRARY_ONLY === "1";
  },

  /**
   * Where to buy (lib/shop-search.ts): a product with no stored offer lists the big online shops,
   * each opening its search for the product. On unless SHOP_SEARCH=0. Read at call time.
   */
  get shopSearch(): boolean {
    return process.env.SHOP_SEARCH !== "0";
  },

  /** Open Food Facts lookups for barcodes not in our catalogue (F7, D4). */
  off: {
    enabled: process.env.OFF_DISABLED !== "1",
    /** Whether a shopper's scan or search may bring a product in from Open Food Facts. */
    get auto(): boolean {
      return process.env.OFF_DISABLED !== "1" && process.env.LIBRARY_ONLY !== "1";
    },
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
  /**
   * Plain-language explanations of a result, written on request (explain.ts): "anthropic"
   * (AI_MODEL, see ai.ts), "fixture" (tests) or "none" (no "Explain" button).
   */
  explainer: (["anthropic", "fixture"].includes(process.env.RESULT_EXPLAINER ?? "") ? process.env.RESULT_EXPLAINER : "none") as "anthropic" | "fixture" | "none",
  /**
   * Web search for a product (product-research.ts): "anthropic", "fixture" (tests) or "none".
   * PRODUCT_RESEARCH; unset, it follows RESULT_EXPLAINER. A search costs about 1 to 3 US cents,
   * once per product per 30 days.
   */
  productResearch: (["anthropic", "fixture", "none"].includes(process.env.PRODUCT_RESEARCH ?? "")
    ? process.env.PRODUCT_RESEARCH
    : ["anthropic", "fixture"].includes(process.env.RESULT_EXPLAINER ?? "")
      ? process.env.RESULT_EXPLAINER
      : "none") as "anthropic" | "fixture" | "none",
  /** New web searches per account per day, and for the whole site per day (the spending limit). */
  researchPerDay: Number(process.env.RESEARCH_DAILY_LIMIT ?? 40),
  researchTotalPerDay: Number(process.env.RESEARCH_DAILY_TOTAL ?? 200),
  /**
   * What orders the options the rules engine allows (docs/recommender.md): "rules" (the rule sort,
   * today's behaviour), "ml" (the Python service in services/recommender, with the rule sort as
   * the fallback) or "ab" (signed-in people are split in two by a hash of their id; guests get
   * "rules"). Whatever the value, the rules engine alone decides which products may be offered.
   * Read at call time, so a test can switch it.
   */
  get recommender(): "rules" | "ml" | "ab" {
    const v = process.env.RECOMMENDER;
    return v === "ml" || v === "ab" ? v : "rules";
  },
  /** Base URL of the service, e.g. http://localhost:8100. */
  get recommenderUrl(): string {
    return (process.env.RECOMMENDER_URL ?? "").replace(/\/+$/, "");
  },
  /** Sent to the service as a bearer token (32 or more random characters). */
  get recommenderSecret(): string {
    return process.env.RECOMMENDER_SECRET ?? "";
  },
  /** After this long without an answer the rule sort is used (50 to 2000 ms; default 300). */
  get recommenderTimeoutMs(): number {
    const n = Number(process.env.RECOMMENDER_TIMEOUT_MS);
    return Number.isFinite(n) && n >= 50 && n <= 2000 ? Math.round(n) : 300;
  },
  /**
   * A learned neighbour from another category may be a candidate only at or above this
   * similarity (0 to 1). Unset: none are, and candidates stay in the scanned product's category.
   * Choose it from the staff judgments (the guide's Procedure 7, step 8) before setting it.
   */
  get recommenderMinSimilarity(): number | null {
    const raw = process.env.RECOMMENDER_MIN_SIMILARITY;
    const n = Number(raw);
    return raw && Number.isFinite(n) && n > 0 && n <= 1 ? n : null;
  },
  /** Label checks from photos per account per day (each one reads up to three photos). */
  labelChecksPerDay: Number(process.env.LABEL_CHECKS_DAILY_LIMIT ?? 20),
  /** Follow-up questions about a result ("Ask about this product", ask.ts) per account per day. */
  asksPerDay: Number(process.env.ASKS_DAILY_LIMIT ?? 30),
  /** Run the background job loop inside the web server (default). Set JOBS_INLINE=0 when a separate worker runs it. */
  jobsInline: process.env.JOBS_INLINE !== "0",
  /** Shared secret a scheduler sends to /api/cron/jobs (Vercel Cron sends it as a bearer token). */
  cronSecret: process.env.CRON_SECRET ?? "",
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

/**
 * With RECOMMENDER=ml or ab, the service's address and secret must be set. Health conditions
 * travel to it, so outside this machine the address must be https.
 */
export function recommenderConfigProblems(env: Readonly<Record<string, string | undefined>> = process.env): string[] {
  if (env.RECOMMENDER !== "ml" && env.RECOMMENDER !== "ab") return [];
  const out: string[] = [];
  let url: URL | null = null;
  try {
    url = new URL(env.RECOMMENDER_URL ?? "");
  } catch {
    /* reported below */
  }
  const local = !!url && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!url || !(url.protocol === "https:" || (url.protocol === "http:" && local))) out.push("RECOMMENDER_URL (https address of the recommender service)");
  if ((env.RECOMMENDER_SECRET ?? "").length < 32) out.push("RECOMMENDER_SECRET (32+ random characters)");
  return out;
}

/** Production refuses to start without real delivery and bot protection. */
export function assertProductionReady(): void {
  if (!isProd || config.e2e) return;
  const missing = [
    // Confirm-by-email sign-up needs real delivery; direct sign-up (config.simpleAuth) runs without.
    !config.simpleAuth && !config.email.resendKey && "RESEND_API_KEY",
    // Resend only sends from a domain verified with it: the placeholder address is refused.
    !!config.email.resendKey && !process.env.EMAIL_FROM && "EMAIL_FROM (an address on the domain verified with Resend)",
    // The bot check is optional, but half of it is a mistake: the form and the server must agree.
    !!config.turnstile.secretKey !== !!config.turnstile.siteKey && "TURNSTILE_SECRET_KEY and NEXT_PUBLIC_TURNSTILE_SITE_KEY (set both or neither)",
    !config.databaseUrl && "DATABASE_URL",
    // On Vercel nothing runs between requests: without the scheduled call no daily job ever runs.
    process.env.VERCEL === "1" && config.cronSecret.length < 16 && "CRON_SECRET (16+ random characters)",
    // Server disks are temporary on most hosts: photos must go to object storage.
    config.storage.driver !== "s3" && "STORAGE_DRIVER=s3",
    config.storage.driver === "s3" && !config.storage.bucket && "S3_BUCKET",
    config.storage.driver === "s3" && !/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(config.storage.uploadOrigin) && "S3_UPLOAD_ORIGIN (https origin of the bucket)",
    // F-02: an unset value silently makes every visitor share one rate-limit bucket. Choose explicitly.
    process.env.VERCEL !== "1" && !["0", "1"].includes(process.env.TRUST_PROXY ?? "") && "TRUST_PROXY=0|1",
    ...recommenderConfigProblems(),
  ].filter(Boolean);
  if (missing.length) throw new Error(`Missing production configuration: ${missing.join(", ")}`);
}
