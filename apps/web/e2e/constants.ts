import { resolve } from "node:path";

export const E2E_DATA_DIR = resolve(__dirname, "../.data/e2e");
export const OUTBOX_FILE = resolve(E2E_DATA_DIR, "outbox.jsonl");
export const E2E_ADMIN_EMAIL = "admin-e2e@example.com";
/** Two more staff accounts for the four-eyes catalogue test (one edits, the other approves). */
export const E2E_EDITOR_EMAIL = "editor-e2e@example.com";
export const E2E_APPROVER_EMAIL = "approver-e2e@example.com";
/** Phase 5: two reviewers for submissions, two admins for rules. */
export const E2E_REVIEWER_A = "reviewer-a-e2e@example.com";
export const E2E_REVIEWER_B = "reviewer-b-e2e@example.com";
export const E2E_RULES_ADMIN_A = "rules-a-e2e@example.com";
export const E2E_RULES_ADMIN_B = "rules-b-e2e@example.com";
export const E2E_REVIEWER_C = "reviewer-c-e2e@example.com";
export const E2E_REVIEWER_D = "reviewer-d-e2e@example.com";

/** Demo catalogue barcodes (seeded in dev/e2e) and Open Food Facts fixture barcodes. */
export const E2E_PARTNERS_ADMIN = "partners-admin-e2e@example.com";
/** Users and roles (A6). */
export const E2E_USERS_ADMIN = "users-admin-e2e@example.com";
/** Runs axe on the admin pages. */
export const E2E_A11Y_ADMIN = "a11y-admin-e2e@example.com";
/** Adds products from Open Food Facts at /admin/off. */
export const E2E_OFF_ADMIN = "off-admin-e2e@example.com";

export const BARCODES = {
  noodles: "2000000000015",
  noodlesC: "2000000000039",
  malt: "2000000000046",
  offFixture: "2000000000077",
  /** OFF fixture sold outside Nigeria, reachable by name search. */
  offAbroad: "5000000000012",
  unknown: "2000000000084",
} as const;
