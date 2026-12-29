import { bigint, bigserial, boolean, date, doublePrecision, index, integer, jsonb, pgTable, primaryKey, real, smallint, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

/**
 * Keep in sync with migrations.ts (the SQL there is the source of truth for the database;
 * this file gives typed queries). A test checks that every table here exists after migrating.
 */

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Lower-cased. Null for phone-only accounts. */
    email: text("email"),
    emailVerifiedAt: ts("email_verified_at"),
    /** E.164, e.g. +2348012345678. */
    phone: text("phone"),
    phoneVerifiedAt: ts("phone_verified_at"),
    passwordHash: text("password_hash"),
    name: text("name"),
    role: text("role").$type<"user" | "reviewer" | "admin">().notNull().default("user"),
    ageConfirmedAt: ts("age_confirmed_at"),
    onboardedAt: ts("onboarded_at"),
    /** TOTP secret, encrypted with the app data key. */
    mfaSecretEnc: text("mfa_secret_enc"),
    mfaEnabledAt: ts("mfa_enabled_at"),
    /** Last accepted TOTP time step (replay protection). */
    mfaLastStep: bigint("mfa_last_step", { mode: "number" }),
    /** Staff stopped this account from submitting products (S1). */
    submittingSuspendedAt: ts("submitting_suspended_at"),
    /** Email copies of in-app notifications (F18). */
    notifyEmail: boolean("notify_email").notNull().default(true),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("users_email_key").on(t.email), uniqueIndex("users_phone_key").on(t.phone)],
);

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    expiresAt: ts("expires_at").notNull(),
    revokedAt: ts("revoked_at"),
    mfaVerifiedAt: ts("mfa_verified_at"),
    userAgent: text("user_agent"),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

/** confirm_email (migration 0027): confirms the email of an account that already exists. */
export type TokenKind = "verify_email" | "reset_password" | "phone_otp" | "confirm_email";

export const authTokens = pgTable(
  "auth_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").$type<TokenKind>().notNull(),
    /** Email or phone the token was sent to. */
    identifier: text("identifier").notNull(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    /** SHA-256 of the token/code; the raw value is never stored. */
    tokenHash: text("token_hash").notNull(),
    /** verify_email: password hash chosen in this sign-up. */
    payload: text("payload"),
    attempts: integer("attempts").notNull().default(0),
    expiresAt: ts("expires_at").notNull(),
    usedAt: ts("used_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("auth_tokens_lookup_idx").on(t.kind, t.identifier)],
);

/** "recommendation_training" (migration 0022): a separate opt-in to log what options a person is shown and picks. */
/**
 * "ai_advice": the person's profile, limits and food log may be sent to the AI provider to write
 * advice for them (ai-advice.ts). Separate from the other two: neither implies it.
 */
export type ConsentPurpose = "health_data" | "recommendation_training" | "ai_advice";

export const consents = pgTable(
  "consents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    purpose: text("purpose").$type<ConsentPurpose>().notNull(),
    policyVersion: text("policy_version").notNull(),
    grantedAt: ts("granted_at").notNull().defaultNow(),
    withdrawnAt: ts("withdrawn_at"),
  },
  (t) => [index("consents_user_idx").on(t.userId)],
);

export const healthProfiles = pgTable("health_profiles", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  /** AES-256-GCM ciphertext of the HealthNeeds JSON. */
  dataEnc: text("data_enc").notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const scans = pgTable(
  "scans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    productId: text("product_id").notNull(),
    rulesVersion: text("rules_version"),
    source: text("source").$type<"app" | "guest_merge">().notNull().default("app"),
    productVersionId: uuid("product_version_id"),
    method: text("method").$type<ScanMethod>().notNull().default("view"),
    /** HMAC of the health needs used (H16): tells us if the profile changed since. */
    profileHash: text("profile_hash"),
    /** AES-256-GCM snapshot of the result as shown (F15). Contains health-derived text. */
    resultEnc: text("result_enc"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("scans_user_idx").on(t.userId, t.createdAt)],
);

export type ScanMethod = "scan" | "photo" | "manual" | "search" | "view" | "recheck" | "guest_merge";
export type ProductKind = "food" | "drink";
export type ProductStatus = "verified" | "unverified" | "pending" | "rejected";
export type VersionStatus = "pending" | "live" | "superseded" | "rejected";
export type LabelBasis = "100g" | "100ml" | "serving";

export const categories = pgTable("categories", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  parentId: text("parent_id"),
  kind: text("kind").$type<ProductKind>().notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const products = pgTable("products", {
  id: text("id").primaryKey(),
  barcode: text("barcode"),
  status: text("status").$type<ProductStatus>().notNull().default("pending"),
  source: text("source").$type<"nutrilens" | "off" | "foodinfo">().notNull().default("nutrilens"),
  categoryId: text("category_id").notNull(),
  searchText: text("search_text").notNull().default(""),
  currentVersionId: uuid("current_version_id"),
  mergedIntoId: text("merged_into_id"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  // Migration 0013 (fix plan 2026-11-25): facts about the product, correctable by staff.
  nafdac: text("nafdac"),
  countries: jsonb("countries").$type<string[]>().notNull().default([]),
  certifications: jsonb("certifications").$type<string[]>().notNull().default([]),
  manufacturer: text("manufacturer"),
  madeIn: text("made_in"),
  allergensReviewed: boolean("allergens_reviewed").notNull().default(false),
  isDemo: boolean("is_demo").notNull().default(false),
  /** A reviewer confirmed it is the product sold in Nigeria (migration 0015). */
  originConfirmed: boolean("origin_confirmed").notNull().default(false),
  lastCheckedAt: ts("last_checked_at"),
  /** A picture of the pack on the source's host (migration 0021; Foodinfo only so far). */
  imageUrl: text("image_url"),
  /** The source's own category or subcategory, as it states it (migration 0022; Foodinfo). */
  sourceCategory: text("source_category"),
  /** The source's processing grade (NOVA) as it states it: "Ultra-processed"… (migration 0022; Foodinfo). */
  processingGrade: text("processing_grade"),
  /** What the product is, in a sentence (migration 0031). */
  description: text("description"),
});

export const productVersions = pgTable("product_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  productId: text("product_id").notNull(),
  versionNo: integer("version_no").notNull(),
  baseVersionId: uuid("base_version_id"),
  status: text("status").$type<VersionStatus>().notNull(),
  categoryId: text("category_id").notNull(),
  kind: text("kind").$type<ProductKind>().notNull(),
  name: text("name").notNull(),
  brand: text("brand").notNull(),
  packSize: doublePrecision("pack_size"),
  ingredientsText: text("ingredients_text").notNull().default(""),
  mayContain: text("may_contain").notNull().default(""),
  labelBasis: text("label_basis").$type<LabelBasis>().notNull(),
  servingSize: doublePrecision("serving_size"),
  label: jsonb("label").$type<Record<string, number | null>>().notNull().default({}),
  energyKcal: doublePrecision("energy_kcal"),
  fatG: doublePrecision("fat_g"),
  saturatesG: doublePrecision("saturates_g"),
  sugarsG: doublePrecision("sugars_g"),
  saltG: doublePrecision("salt_g"),
  carbsG: doublePrecision("carbs_g"),
  proteinG: doublePrecision("protein_g"),
  fibreG: doublePrecision("fibre_g"),
  /** The rest of the label per 100 g/ml (migration 0013): sodium_mg, trans_fat_g… */
  extra: jsonb("extra").$type<Record<string, number | null>>().notNull().default({}),
  notes: jsonb("notes").$type<string[]>().notNull().default([]),
  problems: jsonb("problems").$type<string[]>().notNull().default([]),
  completeness: integer("completeness").notNull(),
  verifies: boolean("verifies").notNull().default(false),
  needsSecondReview: boolean("needs_second_review").notNull(),
  source: text("source").$type<"nutrilens" | "off" | "seed" | "import" | "submission" | "foodinfo">().notNull(),
  sourceRef: text("source_ref"),
  createdBy: uuid("created_by"),
  approvedBy: uuid("approved_by"),
  reviewedAt: ts("reviewed_at"),
  reviewNote: text("review_note"),
  /** Approved by the person who made it, with a reason (migration 0019, REQUIRE_SECOND_REVIEW off). */
  selfApproved: boolean("self_approved").notNull().default(false),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const lookupStats = pgTable(
  "lookup_stats",
  {
    day: date("day", { mode: "string" }).notNull(),
    outcome: text("outcome").$type<"hit" | "off_hit" | "miss" | "invalid">().notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.day, t.outcome] })],
);

export type ReadingStatus = "machine" | "confirmed" | "rejected";

/** Readings of label text in English (migration 0009). Keyed by a hash of the label text. */
export const labelReadings = pgTable("label_readings", {
  textHash: text("text_hash").primaryKey(),
  language: text("language").notNull(),
  isIngredientList: boolean("is_ingredient_list").notNull(),
  ingredientsEn: text("ingredients_en").notNull().default(""),
  mayContainEn: text("may_contain_en").notNull().default(""),
  confidence: doublePrecision("confidence").notNull(),
  notes: text("notes").notNull().default(""),
  model: text("model").notNull(),
  status: text("status").$type<ReadingStatus>().notNull().default("machine"),
  reviewedBy: uuid("reviewed_by"),
  reviewedAt: ts("reviewed_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

/** What the word interpreter said about an avoid word (migration 0010). No link to a person. */
export const avoidWordMeanings = pgTable("avoid_word_meanings", {
  word: text("word").primaryKey(),
  meaning: jsonb("meaning").$type<Record<string, unknown>>().notNull(),
  model: text("model").notNull(),
  rulesVersion: text("rules_version").notNull(),
  asked: integer("asked").notNull().default(1),
  createdAt: ts("created_at").notNull().defaultNow(),
  lastAskedAt: ts("last_asked_at").notNull().defaultNow(),
});

/** Scans and opens per product per day (migration 0014). Counts only, no user. */
export const productDemand = pgTable(
  "product_demand",
  {
    productId: text("product_id").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.productId, t.day] })],
);

/** Products taken out of the catalogue (migration 0017). Their barcodes are never auto-imported again. */
export const removedProducts = pgTable("removed_products", {
  productId: text("product_id").primaryKey(),
  barcode: text("barcode"),
  name: text("name").notNull().default(""),
  reason: text("reason").notNull(),
  exportFile: text("export_file"),
  removedAt: ts("removed_at").notNull().defaultNow(),
});

/** Products put back after the clean-up (migration 0018): the clean-up never removes them again. */
export const restoredProducts = pgTable("restored_products", {
  productId: text("product_id").primaryKey(),
  barcode: text("barcode"),
  name: text("name").notNull().default(""),
  hadIngredients: boolean("had_ingredients").notNull().default(false),
  exportFile: text("export_file"),
  restoredAt: ts("restored_at").notNull().defaultNow(),
});

/** One finding of the re-verification script (scripts/ops/reverify-products.ts). */
export interface RecheckFinding {
  code: string;
  severity: "high" | "medium" | "low";
  source: string;
  text: string;
}

/** Products flagged for a pack check by the re-verification script (migration 0023). */
export const productRechecks = pgTable("product_rechecks", {
  productId: text("product_id").primaryKey(),
  /** The version the findings are about; a newer live version means the flag no longer applies. */
  versionId: uuid("version_id").notNull(),
  severity: text("severity").$type<"high" | "medium">().notNull(),
  findings: jsonb("findings").$type<RecheckFinding[]>().notNull().default([]),
  reportDate: date("report_date", { mode: "string" }).notNull(),
  flaggedAt: ts("flagged_at").notNull().defaultNow(),
  dismissedAt: ts("dismissed_at"),
  dismissedBy: uuid("dismissed_by"),
  dismissNote: text("dismiss_note"),
});

/** What a web search found about a product (apps/web/src/lib/estimate.ts: Research). */
export interface ProductResearch {
  found: boolean;
  basis: "product" | "similar" | "knowledge";
  name: string | null;
  brand: string | null;
  kind: "food" | "drink" | null;
  ingredientsText: string;
  contains: string;
  mayContain: string;
  nutr: { energy_kcal: number | null; fat_g: number | null; saturates_g: number | null; sugars_g: number | null; salt_g: number | null };
  about: string;
  notice: { text: string; url: string } | null;
  sources: { url: string; title: string }[];
  model: string;
  at: string;
}

export const productResearch = pgTable("product_research", {
  key: text("key").primaryKey(),
  result: jsonb("result").$type<ProductResearch>().notNull(),
  searchedAt: ts("searched_at").notNull().defaultNow(),
});

export const lookupMisses = pgTable("lookup_misses", {
  barcode: text("barcode").primaryKey(),
  firstAt: ts("first_at").notNull().defaultNow(),
  lastAt: ts("last_at").notNull().defaultNow(),
  count: integer("count").notNull().default(1),
  offCheckedAt: ts("off_checked_at"),
});

export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  windowStart: ts("window_start").notNull(),
  count: integer("count").notNull(),
});

export const auditLog = pgTable("audit_log", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  actorId: uuid("actor_id"),
  action: text("action").notNull(),
  target: text("target"),
  metadata: jsonb("metadata").$type<Record<string, unknown>>(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const outbox = pgTable("outbox", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  channel: text("channel").$type<"email" | "sms">().notNull(),
  to: text("to").notNull(),
  subject: text("subject"),
  body: text("body").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export type SubmissionStatus = "processing" | "needs_check" | "submitted" | "needs_fix" | "approved" | "rejected" | "duplicate" | "withdrawn";
export type PhotoSlot = "front" | "ingredients" | "nutrition" | "report";
export type ReportKind = "label_differs" | "wrong_nutrition" | "allergen_missing" | "other";

export const submissions = pgTable("submissions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull(),
  barcode: text("barcode"),
  status: text("status").$type<SubmissionStatus>().notNull().default("processing"),
  fields: jsonb("fields").$type<Record<string, string>>().notNull().default({}),
  ocr: jsonb("ocr").$type<Record<string, { value: string; confidence: number }> | null>(),
  flags: jsonb("flags").$type<{ field: string; message: string }[]>().notNull().default([]),
  duplicateCandidates: jsonb("duplicate_candidates").$type<{ productId: string; name: string; brand: string; reason: string }[]>().notNull().default([]),
  reviewerMessage: text("reviewer_message"),
  productId: text("product_id"),
  claimedBy: uuid("claimed_by"),
  claimedUntil: ts("claimed_until"),
  decidedBy: uuid("decided_by"),
  decidedAt: ts("decided_at"),
  revision: integer("revision").notNull().default(1),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const reports = pgTable("reports", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull(),
  productId: text("product_id").notNull(),
  productVersionId: uuid("product_version_id"),
  kind: text("kind").$type<ReportKind>().notNull(),
  note: text("note").notNull().default(""),
  status: text("status").$type<"open" | "resolved" | "dismissed">().notNull().default("open"),
  resolution: text("resolution"),
  claimedBy: uuid("claimed_by"),
  claimedUntil: ts("claimed_until"),
  decidedBy: uuid("decided_by"),
  decidedAt: ts("decided_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const photos = pgTable("photos", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull(),
  submissionId: uuid("submission_id"),
  reportId: uuid("report_id"),
  slot: text("slot").$type<PhotoSlot>().notNull(),
  storageKey: text("storage_key").notNull(),
  width: integer("width").notNull(),
  height: integer("height").notNull(),
  bytes: integer("bytes").notNull(),
  moderation: text("moderation").$type<"pending" | "ok" | "removed">().notNull().default("pending"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const jobs = pgTable("jobs", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  kind: text("kind").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  status: text("status").$type<"queued" | "running" | "done" | "failed">().notNull().default("queued"),
  attempts: integer("attempts").notNull().default(0),
  runAfter: ts("run_after").notNull().defaultNow(),
  lockedUntil: ts("locked_until"),
  lastError: text("last_error"),
  dedupeKey: text("dedupe_key"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const rulesVersions = pgTable("rules_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  version: text("version").notNull(),
  config: jsonb("config").$type<Record<string, unknown>>().notNull(),
  status: text("status").$type<"draft" | "published" | "discarded">().notNull().default("draft"),
  notes: text("notes").notNull().default(""),
  createdBy: uuid("created_by").notNull(),
  approvedBy: uuid("approved_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  publishedAt: ts("published_at"),
});

// ---------------------------------------------------------------- Phase 6 (migration 0005)

export const savedProducts = pgTable(
  "saved_products",
  {
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    productId: text("product_id").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.productId] })],
);

export const consumptionLogs = pgTable(
  "consumption_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    scanId: uuid("scan_id"),
    /**
     * Who ate it (migration 0028): one of the people the account shops for, by the id kept in
     * the encrypted health profile. Null: the account holder.
     */
    personId: uuid("person_id"),
    productId: text("product_id").notNull(),
    productVersionId: uuid("product_version_id"),
    /** g (food) or ml (drink). */
    quantity: doublePrecision("quantity").notNull(),
    eatenAt: ts("eaten_at").notNull().defaultNow(),
    /** Estimates at logging time; null = missing on the label (totals are lower bounds). */
    sugarsG: doublePrecision("sugars_g"),
    /** Migration 0016. */
    carbsG: doublePrecision("carbs_g"),
    /** Migration 0024. */
    fatG: doublePrecision("fat_g"),
    saturatesG: doublePrecision("saturates_g"),
    saltG: doublePrecision("salt_g"),
    energyKcal: doublePrecision("energy_kcal"),
    hasGaps: boolean("has_gaps").notNull().default(false),
    /** Client-generated id: an entry queued offline is stored once (W6). */
    clientId: text("client_id"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("consumption_logs_user_idx").on(t.userId, t.eatenAt)],
);

export type NotificationKind = "submission_decision" | "report_resolved" | "safety_alert";

export const notifications = pgTable(
  "notifications",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").$type<NotificationKind>().notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    /** In-app path only (starts with "/"). */
    href: text("href"),
    dedupeKey: text("dedupe_key"),
    readAt: ts("read_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("notifications_user_idx").on(t.userId, t.createdAt)],
);

export const partners = pgTable("partners", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  website: text("website").notNull(),
  disclosure: text("disclosure").notNull(),
  active: boolean("active").notNull().default(true),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const offers = pgTable("offers", {
  id: uuid("id").primaryKey().defaultRandom(),
  partnerId: text("partner_id").notNull(),
  productId: text("product_id").notNull(),
  priceKobo: integer("price_kobo").notNull(),
  url: text("url").notNull(),
  asOf: ts("as_of").notNull(),
  active: boolean("active").notNull().default(true),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const offerClicks = pgTable(
  "offer_clicks",
  {
    day: date("day").notNull(),
    offerId: uuid("offer_id").notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.day, t.offerId] })],
);

/** Daily counters per named event. No user ids, IPs or cookies. */
export const analyticsDaily = pgTable(
  "analytics_daily",
  {
    day: date("day").notNull(),
    event: text("event").notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.day, t.event] })],
);

// ---------------------------------------------------------------- Recommender (migration 0022)

/** Learned neighbours of a product, replaced every night by the Python job. Catalogue data. */
export const productNeighbours = pgTable(
  "product_neighbours",
  {
    productId: text("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
    neighbourId: text("neighbour_id").notNull().references(() => products.id, { onDelete: "cascade" }),
    similarity: real("similarity").notNull(),
    rank: smallint("rank").notNull(),
    modelVersion: text("model_version").notNull(),
  },
  (t) => [primaryKey({ columns: [t.productId, t.neighbourId] }), index("product_neighbours_rank_idx").on(t.productId, t.rank)],
);

export type RecModelKind = "substitutes" | "ranker" | "taste";

/** Model registry: at most one live model of each kind (a partial unique index). */
export const recModels = pgTable("rec_models", {
  version: text("version").primaryKey(),
  kind: text("kind").$type<RecModelKind>().notNull(),
  status: text("status").$type<"candidate" | "live" | "retired">().notNull().default("candidate"),
  metrics: jsonb("metrics").$type<Record<string, unknown>>().notNull().default({}),
  trainedAt: ts("trained_at").notNull().defaultNow(),
});

/** Staff grades of a candidate for an audit profile (never a real person's profile). */
export const recJudgments = pgTable(
  "rec_judgments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    raterId: uuid("rater_id").notNull(),
    profileKey: text("profile_key").notNull(),
    productId: text("product_id").notNull(),
    candidateId: text("candidate_id").notNull(),
    grade: smallint("grade").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("rec_judgments_rater_id_profile_key_product_id_candidate_id_key").on(t.raterId, t.profileKey, t.productId, t.candidateId)],
);

export type RecEventKind = "shown" | "tapped" | "compared" | "saved" | "eaten";

/** What a consenting person was shown and did. Personal: row-level security, owner only. */
export const recEvents = pgTable(
  "rec_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    scanId: uuid("scan_id"),
    impressionId: uuid("impression_id").notNull(),
    productId: text("product_id").notNull(),
    candidateId: text("candidate_id").notNull(),
    position: smallint("position").notNull(),
    event: text("event").$type<RecEventKind>().notNull(),
    /** "rules" or a model version. */
    ranker: text("ranker").notNull(),
    shuffled: boolean("shuffled").notNull().default(false),
    /** Encrypted feature snapshot, on "shown" rows only. */
    featuresEnc: text("features_enc"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("rec_events_user_idx").on(t.userId, t.createdAt)],
);

export const ALL_TABLES = [
  "users", "sessions", "auth_tokens", "consents", "health_profiles", "scans", "rate_limits", "audit_log", "outbox",
  "categories", "products", "product_versions", "lookup_stats", "lookup_misses", "label_readings", "avoid_word_meanings",
  "submissions", "reports", "photos", "jobs", "rules_versions",
  "saved_products", "consumption_logs", "notifications", "partners", "offers", "offer_clicks", "analytics_daily",
  "product_neighbours", "rec_models", "rec_judgments", "rec_events", "product_rechecks", "product_research",
] as const;

/** Tables holding a user's personal data: protected by row-level security. */
export const RLS_TABLES = [
  "consents", "health_profiles", "scans", "submissions", "reports", "photos", "saved_products", "consumption_logs", "notifications", "rec_events",
] as const;
