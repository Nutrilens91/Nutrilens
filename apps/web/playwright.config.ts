import { resolve } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import {
  E2E_ADMIN_EMAIL,
  E2E_APPROVER_EMAIL,
  E2E_DATA_DIR as DATA_DIR,
  E2E_EDITOR_EMAIL,
  E2E_REVIEWER_A,
  E2E_REVIEWER_B,
  E2E_REVIEWER_C,
  E2E_REVIEWER_D,
  E2E_RULES_ADMIN_A,
  E2E_RULES_ADMIN_B,
  E2E_PARTNERS_ADMIN,
  E2E_USERS_ADMIN,
  E2E_A11Y_ADMIN,
  E2E_OFF_ADMIN,
  OUTBOX_FILE,
} from "./e2e/constants";

const PORT = Number(process.env.E2E_PORT ?? 3100);
// Bind to loopback only: the test server runs with relaxed e2e settings and must not be reachable from the LAN.
const baseURL = `http://127.0.0.1:${PORT}`;

/**
 * End-to-end tests run against a PRODUCTION build (`next start`) with a fresh embedded
 * database each run. Emails and texts go to OUTBOX_FILE, which the tests read.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : 4,
  timeout: 60_000,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: { baseURL, trace: "retain-on-failure" },
  projects: [
    { name: "mobile", use: { ...devices["Pixel 7"] } },
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
  ],
  webServer: {
    command: `node -e "require('fs').rmSync(process.argv[1],{recursive:true,force:true})" "${DATA_DIR}" && npx next start -H 127.0.0.1 -p ${PORT}`,
    url: `${baseURL}/`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      NUTRILENS_E2E: "1",
      // The e2e suite covers the full confirm-by-email sign-up, not the temporary direct one.
      SIMPLE_AUTH: "0",
      APP_URL: baseURL,
      SESSION_SECRET: "e2e-only-secret-e2e-only-secret-e2e-only",
      HEALTH_DATA_KEY: Buffer.alloc(32, 9).toString("base64"),
      DATABASE_DIR: resolve(DATA_DIR, "db"),
      // The server also reads apps/web/.env.local. Blank whatever a developer may have there, so
      // the tests never run against the development database or call real services.
      DATABASE_URL: "",
      RECOMMENDER: "rules",
      FOODINFO_API_KEY: "",
      RESEND_API_KEY: "",
      TURNSTILE_SECRET_KEY: "",
      OUTBOX_FILE,
      NUTRILENS_E2E_ADMIN_EMAIL: [E2E_ADMIN_EMAIL, E2E_EDITOR_EMAIL, E2E_APPROVER_EMAIL, E2E_REVIEWER_A, E2E_REVIEWER_B, E2E_REVIEWER_C, E2E_REVIEWER_D, E2E_RULES_ADMIN_A, E2E_RULES_ADMIN_B, E2E_PARTNERS_ADMIN, E2E_USERS_ADMIN, E2E_A11Y_ADMIN, E2E_OFF_ADMIN].join(","),
      // Phase 5: fixed label-reading results, photos in the test data folder.
      OCR_PROVIDER: "fixture",
      // Explain this result: a fixed explanation built from the result (no network).
      RESULT_EXPLAINER: "fixture",
      UPLOAD_DIR: resolve(DATA_DIR, "uploads"),
      // Open Food Facts is replaced by a local fixture route (no network in tests).
      OFF_BASE_URL: `${baseURL}/dev/off`,
      OFF_SEARCH_URL: `${baseURL}/dev/off`,
      // Lets each simulated person have their own IP (X-Forwarded-For) so rate limits are per person.
      TRUST_PROXY: "1",
      // The test server is plain http, so the __Host- cookie prefix (which needs https) is off.
      NUTRILENS_INSECURE_COOKIE: "1",
    },
  },
});
