/**
 * Ordered SQL migrations. Never edit one that has shipped; add a new one.
 * Embedded as strings so they bundle cleanly into the Next.js server.
 */
export interface Migration {
  name: string;
  sql: string;
}

export const MIGRATIONS: readonly Migration[] = [
  {
    name: "0001_accounts",
    sql: /* sql */ `
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text,
  email_verified_at timestamptz,
  phone text,
  phone_verified_at timestamptz,
  password_hash text,
  name text,
  role text NOT NULL DEFAULT 'user' CHECK (role IN ('user','reviewer','admin')),
  age_confirmed_at timestamptz,
  onboarded_at timestamptz,
  mfa_secret_enc text,
  mfa_enabled_at timestamptz,
  mfa_last_step bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (email IS NULL OR email = lower(email)),
  CHECK (email IS NOT NULL OR phone IS NOT NULL)
);
CREATE UNIQUE INDEX users_email_key ON users (email);
CREATE UNIQUE INDEX users_phone_key ON users (phone);

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  mfa_verified_at timestamptz,
  user_agent text
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

CREATE TABLE auth_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('verify_email','reset_password','phone_otp')),
  identifier text NOT NULL,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL,
  -- verify_email: the password hash chosen in THIS sign-up (prevents pre-registration hijack).
  payload text,
  attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_tokens_lookup_idx ON auth_tokens (kind, identifier);
CREATE INDEX auth_tokens_hash_idx ON auth_tokens (token_hash);

CREATE TABLE consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('health_data')),
  policy_version text NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz
);
CREATE INDEX consents_user_idx ON consents (user_id);

CREATE TABLE health_profiles (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data_enc text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE scans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id text NOT NULL,
  rules_version text,
  source text NOT NULL DEFAULT 'app' CHECK (source IN ('app','guest_merge')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX scans_user_idx ON scans (user_id, created_at);

CREATE TABLE rate_limits (
  key text PRIMARY KEY,
  window_start timestamptz NOT NULL,
  count integer NOT NULL
);

CREATE TABLE audit_log (
  id bigserial PRIMARY KEY,
  actor_id uuid,
  action text NOT NULL,
  target text,
  metadata jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE outbox (
  id bigserial PRIMARY KEY,
  channel text NOT NULL CHECK (channel IN ('email','sms')),
  "to" text NOT NULL,
  subject text,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
`,
  },
  {
    name: "0002_row_level_security",
    sql: /* sql */ `
-- Second layer behind the session-scoped data-access layer (loophole W9).
-- Personal-data queries run inside a transaction that does
--   SET LOCAL ROLE nutrilens_app; set_config('app.user_id', <session user>, true)
-- so even a buggy query can only ever see the signed-in user's rows.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nutrilens_app') THEN
    CREATE ROLE nutrilens_app NOLOGIN;
  END IF;
END $$;
GRANT nutrilens_app TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO nutrilens_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON consents, health_profiles, scans TO nutrilens_app;

CREATE FUNCTION app_user_id() RETURNS uuid LANGUAGE sql STABLE AS
  $fn$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $fn$;
GRANT EXECUTE ON FUNCTION app_user_id() TO nutrilens_app;

ALTER TABLE consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE consents FORCE ROW LEVEL SECURITY;
CREATE POLICY consents_owner ON consents USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());

ALTER TABLE health_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE health_profiles FORCE ROW LEVEL SECURITY;
CREATE POLICY health_profiles_owner ON health_profiles USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());

ALTER TABLE scans ENABLE ROW LEVEL SECURITY;
ALTER TABLE scans FORCE ROW LEVEL SECURITY;
CREATE POLICY scans_owner ON scans USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());

-- The audit log is append-only, even for the table owner (loophole S6).
CREATE FUNCTION audit_log_immutable() RETURNS trigger LANGUAGE plpgsql AS
  $fn$ BEGIN RAISE EXCEPTION 'audit_log is append-only'; END $fn$;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_immutable();
`,
  },
  {
    name: "0003_catalogue",
    sql: /* sql */ `
-- Phase 3: catalogue (products + immutable versions), lookup stats, scan snapshots.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE categories (
  id text PRIMARY KEY CHECK (id ~ '^[a-z0-9-]{2,60}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  parent_id text REFERENCES categories(id),
  kind text NOT NULL CHECK (kind IN ('food','drink')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE products (
  id text PRIMARY KEY CHECK (id ~ '^[a-zA-Z0-9-]{2,80}$'),
  -- Canonical GTIN (see packages/rules barcode.ts). One live barcode per product.
  barcode text CHECK (barcode ~ '^([0-9]{8}|[0-9]{13,14})$'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('verified','unverified','pending','rejected')),
  source text NOT NULL DEFAULT 'nutrilens' CHECK (source IN ('nutrilens','off')),
  -- Denormalised from the live version, for search and category queries.
  category_id text NOT NULL REFERENCES categories(id),
  search_text text NOT NULL DEFAULT '',
  current_version_id uuid,
  merged_into_id text REFERENCES products(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (merged_into_id IS NULL OR merged_into_id <> id)
);
CREATE UNIQUE INDEX products_barcode_key ON products (barcode) WHERE merged_into_id IS NULL AND barcode IS NOT NULL;
CREATE INDEX products_category_idx ON products (category_id) WHERE merged_into_id IS NULL;
CREATE INDEX products_search_trgm ON products USING gin (search_text gin_trgm_ops);

CREATE TABLE product_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id text NOT NULL REFERENCES products(id),
  version_no integer NOT NULL,
  -- The live version this edit started from (optimistic concurrency).
  base_version_id uuid,
  status text NOT NULL CHECK (status IN ('pending','live','superseded','rejected')),
  category_id text NOT NULL REFERENCES categories(id),
  kind text NOT NULL CHECK (kind IN ('food','drink')),
  name text NOT NULL,
  brand text NOT NULL,
  pack_size double precision CHECK (pack_size IS NULL OR pack_size > 0),
  ingredients_text text NOT NULL DEFAULT '',
  may_contain text NOT NULL DEFAULT '',
  label_basis text NOT NULL CHECK (label_basis IN ('100g','100ml','serving')),
  serving_size double precision,
  -- The values as printed, before normalisation (H13), so a reviewer can re-check them.
  label jsonb NOT NULL DEFAULT '{}',
  energy_kcal double precision,
  fat_g double precision,
  saturates_g double precision,
  sugars_g double precision,
  salt_g double precision,
  carbs_g double precision,
  protein_g double precision,
  notes jsonb NOT NULL DEFAULT '[]',
  problems jsonb NOT NULL DEFAULT '[]',
  completeness integer NOT NULL CHECK (completeness BETWEEN 0 AND 6),
  -- Publishing this version marks the product Verified.
  verifies boolean NOT NULL DEFAULT false,
  -- Changes allergens, ingredients, a band, or verification: needs a second reviewer (A2).
  needs_second_review boolean NOT NULL,
  source text NOT NULL CHECK (source IN ('nutrilens','off','seed','import')),
  source_ref text,
  -- Staff ids are kept even if the account is later deleted (no FK: rows are immutable).
  created_by uuid,
  approved_by uuid,
  reviewed_at timestamptz,
  review_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (product_id, version_no)
);
CREATE INDEX product_versions_pending_idx ON product_versions (created_at) WHERE status = 'pending';

ALTER TABLE products ADD CONSTRAINT products_current_version_fk
  FOREIGN KEY (current_version_id) REFERENCES product_versions(id) DEFERRABLE INITIALLY DEFERRED;

-- Versions are immutable records (A3). Only the review fields change, only along
-- pending → live | rejected and live → superseded, and four-eyes is enforced here too (A2).
CREATE FUNCTION product_versions_guard() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  review_cols text[] := ARRAY['status','approved_by','reviewed_at','review_note'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'product_versions are immutable';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - review_cols) IS DISTINCT FROM (to_jsonb(OLD) - review_cols) THEN
      RAISE EXCEPTION 'product_versions are immutable; create a new version';
    END IF;
    IF NOT ((OLD.status = 'pending' AND NEW.status IN ('live','rejected'))
         OR (OLD.status = 'live' AND NEW.status = 'superseded'
             AND NEW.approved_by IS NOT DISTINCT FROM OLD.approved_by)) THEN
      RAISE EXCEPTION 'product_versions: invalid status change % -> %', OLD.status, NEW.status;
    END IF;
  END IF;
  IF NEW.status = 'live' AND NEW.needs_second_review AND NEW.created_by IS NOT NULL
     AND (NEW.approved_by IS NULL OR NEW.approved_by = NEW.created_by) THEN
    RAISE EXCEPTION 'four-eyes: a second reviewer must approve this version';
  END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER product_versions_guard BEFORE INSERT OR UPDATE OR DELETE ON product_versions
  FOR EACH ROW EXECUTE FUNCTION product_versions_guard();
CREATE TRIGGER product_versions_no_truncate BEFORE TRUNCATE ON product_versions
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_immutable();

-- Lookup outcomes per day, for the not-found rate (D8). No user ids.
CREATE TABLE lookup_stats (
  day date NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('hit','off_hit','miss','invalid')),
  count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, outcome)
);
-- Barcodes nobody could find: the seeding sprint's to-do list.
CREATE TABLE lookup_misses (
  barcode text PRIMARY KEY,
  first_at timestamptz NOT NULL DEFAULT now(),
  last_at timestamptz NOT NULL DEFAULT now(),
  count integer NOT NULL DEFAULT 1,
  off_checked_at timestamptz
);

-- Scans become real actions with a stored, encrypted result snapshot (F8/F15, H16).
ALTER TABLE scans ADD COLUMN product_version_id uuid;
ALTER TABLE scans ADD COLUMN method text NOT NULL DEFAULT 'view'
  CHECK (method IN ('scan','photo','manual','search','view','recheck','guest_merge'));
ALTER TABLE scans ADD COLUMN profile_hash text;
ALTER TABLE scans ADD COLUMN result_enc text;

GRANT SELECT ON categories, products, product_versions TO nutrilens_app;

-- Starter leaf categories for Nigerian packaged foods (admins add more in /admin/categories).
INSERT INTO categories (id, name, kind) VALUES
  ('uncategorised', 'Not yet categorised', 'food'),
  ('instant-noodles', 'Instant noodles', 'food'),
  ('pasta', 'Pasta and spaghetti', 'food'),
  ('biscuits', 'Biscuits and cookies', 'food'),
  ('breakfast-cereals', 'Breakfast cereals', 'food'),
  ('bread', 'Bread', 'food'),
  ('snacks', 'Crisps and snacks', 'food'),
  ('seasoning-cubes', 'Seasoning cubes', 'food'),
  ('tomato-paste', 'Tomato paste', 'food'),
  ('spreads', 'Spreads', 'food'),
  ('milk-powder', 'Milk powder', 'food'),
  ('malt-drinks', 'Malt drinks', 'drink'),
  ('soft-drinks', 'Soft drinks', 'drink'),
  ('juice-drinks', 'Juice drinks', 'drink'),
  ('yoghurt-drinks', 'Yoghurt drinks', 'drink'),
  ('chocolate-drinks', 'Chocolate and malted drink powders', 'drink'),
  ('water', 'Water', 'drink');
`,
  },
  {
    name: "0004_submissions_review",
    sql: /* sql */ `
-- Phase 5: product submissions (F16), reports (F17), photos (S3), review queue (A1),
-- background jobs (OCR), rules versions (A4).

ALTER TABLE users ADD COLUMN submitting_suspended_at timestamptz;
ALTER TABLE product_versions DROP CONSTRAINT product_versions_source_check;
ALTER TABLE product_versions ADD CONSTRAINT product_versions_source_check
  CHECK (source IN ('nutrilens','off','seed','import','submission'));

CREATE TABLE submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  barcode text CHECK (barcode IS NULL OR barcode ~ '^([0-9]{8}|[0-9]{13,14})$'),
  status text NOT NULL DEFAULT 'processing' CHECK (status IN
    ('processing','needs_check','submitted','needs_fix','approved','rejected','duplicate','withdrawn')),
  -- Values the submitter confirmed (or the reviewer corrected).
  fields jsonb NOT NULL DEFAULT '{}',
  -- What the text reader found, with a confidence per field.
  ocr jsonb,
  flags jsonb NOT NULL DEFAULT '[]',
  duplicate_candidates jsonb NOT NULL DEFAULT '[]',
  -- Shown to the submitter when a fix is requested or it's rejected.
  reviewer_message text,
  product_id text REFERENCES products(id),
  claimed_by uuid,
  claimed_until timestamptz,
  decided_by uuid,
  decided_at timestamptz,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX submissions_user_idx ON submissions (user_id, created_at);
CREATE INDEX submissions_queue_idx ON submissions (status, created_at) WHERE status = 'submitted';

CREATE TABLE reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id text NOT NULL REFERENCES products(id),
  product_version_id uuid,
  kind text NOT NULL CHECK (kind IN ('label_differs','wrong_nutrition','allergen_missing','other')),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','dismissed')),
  resolution text,
  claimed_by uuid,
  claimed_until timestamptz,
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reports_queue_idx ON reports (status, created_at) WHERE status = 'open';
CREATE INDEX reports_user_idx ON reports (user_id, created_at);

CREATE TABLE photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  submission_id uuid REFERENCES submissions(id) ON DELETE CASCADE,
  report_id uuid REFERENCES reports(id) ON DELETE CASCADE,
  slot text NOT NULL CHECK (slot IN ('front','ingredients','nutrition','report')),
  storage_key text NOT NULL UNIQUE,
  width integer NOT NULL,
  height integer NOT NULL,
  bytes integer NOT NULL,
  moderation text NOT NULL DEFAULT 'pending' CHECK (moderation IN ('pending','ok','removed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((submission_id IS NULL) <> (report_id IS NULL))
);
CREATE INDEX photos_submission_idx ON photos (submission_id);
CREATE INDEX photos_report_idx ON photos (report_id);

-- Background jobs (OCR, retention, audit export). Claimed with FOR UPDATE SKIP LOCKED.
CREATE TABLE jobs (
  id bigserial PRIMARY KEY,
  kind text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed')),
  attempts integer NOT NULL DEFAULT 0,
  run_after timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  last_error text,
  -- At most one queued/running job per key (e.g. one OCR job per submission).
  dedupe_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_ready_idx ON jobs (run_after) WHERE status = 'queued';
CREATE UNIQUE INDEX jobs_dedupe_key ON jobs (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('queued','running');

-- Rules versions (A4). Published versions are immutable; publishing needs a second admin.
CREATE TABLE rules_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version text NOT NULL UNIQUE,
  config jsonb NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','discarded')),
  notes text NOT NULL DEFAULT '',
  created_by uuid NOT NULL,
  approved_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE FUNCTION rules_versions_guard() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'rules_versions are kept for the record'; END IF;
  IF TG_OP = 'UPDATE' AND OLD.status <> 'draft' THEN
    RAISE EXCEPTION 'rules version % is % and can no longer change', OLD.version, OLD.status;
  END IF;
  IF NEW.status = 'published' AND (NEW.approved_by IS NULL OR NEW.approved_by = NEW.created_by) THEN
    RAISE EXCEPTION 'four-eyes: a second admin must publish a rules version';
  END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER rules_versions_guard BEFORE INSERT OR UPDATE OR DELETE ON rules_versions
  FOR EACH ROW EXECUTE FUNCTION rules_versions_guard();

-- Row-level security: a submitter sees only their own submissions, reports and photos;
-- staff see all of them only when the query runs with a real staff id (checked against
-- users.role); background jobs run with app.system = 'on'.
CREATE FUNCTION app_is_staff() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
  $fn$ SELECT EXISTS (SELECT 1 FROM users WHERE id = nullif(current_setting('app.staff_id', true), '')::uuid AND role IN ('reviewer','admin')) $fn$;
REVOKE ALL ON FUNCTION app_is_staff() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_is_staff() TO nutrilens_app;
CREATE FUNCTION app_is_system() RETURNS boolean LANGUAGE sql STABLE AS
  $fn$ SELECT coalesce(current_setting('app.system', true), '') = 'on' $fn$;
GRANT EXECUTE ON FUNCTION app_is_system() TO nutrilens_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON submissions, reports, photos TO nutrilens_app;
ALTER TABLE submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE submissions FORCE ROW LEVEL SECURITY;
CREATE POLICY submissions_access ON submissions
  USING (user_id = app_user_id() OR app_is_staff() OR app_is_system())
  WITH CHECK (user_id = app_user_id() OR app_is_staff() OR app_is_system());
ALTER TABLE reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE reports FORCE ROW LEVEL SECURITY;
CREATE POLICY reports_access ON reports
  USING (user_id = app_user_id() OR app_is_staff() OR app_is_system())
  WITH CHECK (user_id = app_user_id() OR app_is_staff() OR app_is_system());
ALTER TABLE photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE photos FORCE ROW LEVEL SECURITY;
CREATE POLICY photos_access ON photos
  USING (user_id = app_user_id() OR app_is_staff() OR app_is_system())
  WITH CHECK (user_id = app_user_id() OR app_is_staff() OR app_is_system());
`,
  },
  {
    name: "0005_logging_offers_alerts",
    sql: `
-- Phase 6: saved products, consumption log (F13/F14), notifications (F18), partner offers
-- (F11, C2-C4, D9), offer click counts, and privacy-respecting daily analytics counters.

-- Background jobs (nightly re-assessment, H15) must read every user's scans.
DROP POLICY scans_owner ON scans;
CREATE POLICY scans_owner ON scans
  USING (user_id = app_user_id() OR app_is_system())
  WITH CHECK (user_id = app_user_id() OR app_is_system());

CREATE TABLE saved_products (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE consumption_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scan_id uuid REFERENCES scans(id) ON DELETE SET NULL,
  product_id text NOT NULL,
  product_version_id uuid,
  -- Amount eaten in g (food) or ml (drink).
  quantity double precision NOT NULL CHECK (quantity > 0),
  eaten_at timestamptz NOT NULL DEFAULT now(),
  -- Estimates at the time of logging; NULL = value missing on the label (totals are lower bounds).
  sugars_g double precision,
  salt_g double precision,
  energy_kcal double precision,
  has_gaps boolean NOT NULL DEFAULT false,
  -- Client-generated id so an entry queued offline is stored once (W6).
  client_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX consumption_logs_user_idx ON consumption_logs (user_id, eaten_at);
CREATE UNIQUE INDEX consumption_logs_client_idx ON consumption_logs (user_id, client_id) WHERE client_id IS NOT NULL;

CREATE TABLE notifications (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('submission_decision', 'report_resolved', 'safety_alert')),
  title text NOT NULL,
  body text NOT NULL,
  -- In-app path only (starts with "/").
  href text CHECK (href IS NULL OR href LIKE '/%'),
  dedupe_key text,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at);
CREATE UNIQUE INDEX notifications_dedupe_idx ON notifications (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;

ALTER TABLE users ADD COLUMN notify_email boolean NOT NULL DEFAULT true;

GRANT SELECT, INSERT, UPDATE, DELETE ON saved_products, consumption_logs, notifications TO nutrilens_app;
GRANT USAGE ON SEQUENCE notifications_id_seq TO nutrilens_app;
ALTER TABLE saved_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE saved_products FORCE ROW LEVEL SECURITY;
CREATE POLICY saved_products_owner ON saved_products
  USING (user_id = app_user_id() OR app_is_system())
  WITH CHECK (user_id = app_user_id() OR app_is_system());
ALTER TABLE consumption_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE consumption_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY consumption_logs_owner ON consumption_logs
  USING (user_id = app_user_id() OR app_is_system())
  WITH CHECK (user_id = app_user_id() OR app_is_system());
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY notifications_owner ON notifications
  USING (user_id = app_user_id() OR app_is_system())
  WITH CHECK (user_id = app_user_id() OR app_is_system());

-- Partner offers. Ranking never reads these tables (C1); offers are joined after ranking.
CREATE TABLE partners (
  id text PRIMARY KEY CHECK (id ~ '^[a-z0-9-]{2,40}$'),
  name text NOT NULL,
  website text NOT NULL CHECK (website LIKE 'https://%'),
  -- Shown in the disclosure sheet before any redirect (C2).
  disclosure text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id text NOT NULL REFERENCES partners(id),
  product_id text NOT NULL REFERENCES products(id),
  price_kobo integer NOT NULL CHECK (price_kobo > 0),
  -- Only https URLs are stored; /go/[offerId] follows only these (D9).
  url text NOT NULL CHECK (url LIKE 'https://%'),
  -- When the price was true; offers older than 14 days are hidden (C3).
  as_of timestamptz NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (partner_id, product_id)
);
CREATE INDEX offers_product_idx ON offers (product_id) WHERE active;

-- Click counts per offer per day. No user id, no IP (C4, privacy).
CREATE TABLE offer_clicks (
  day date NOT NULL,
  offer_id uuid NOT NULL REFERENCES offers(id) ON DELETE CASCADE,
  count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, offer_id)
);

-- Privacy-respecting analytics: daily counters per named event. No user ids, IPs or cookies.
CREATE TABLE analytics_daily (
  day date NOT NULL,
  event text NOT NULL CHECK (event ~ '^[a-z0-9_.]{2,60}$'),
  count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, event)
);

GRANT SELECT ON partners, offers TO nutrilens_app;
`,
  },
  {
    name: "0006_more_categories",
    sql: /* sql */ `
-- Staples on Nigerian shelves that the Open Food Facts snapshot brought in without a home.
-- An admin may already have made some of these in /admin/categories: keep theirs.
INSERT INTO categories (id, name, kind) VALUES
  ('rice', 'Rice', 'food'),
  ('flour', 'Flour, semolina and swallow', 'food'),
  ('cooking-oil', 'Cooking oils', 'food'),
  ('canned-fish', 'Sardines and canned fish', 'food'),
  ('sugar', 'Sugar', 'food'),
  ('custard', 'Custard and pap', 'food'),
  ('sauces', 'Sauces, ketchup and mayonnaise', 'food'),
  ('confectionery', 'Sweets and chocolate', 'food'),
  ('milk', 'Milk (liquid and evaporated)', 'drink'),
  ('tea-coffee', 'Tea and coffee', 'drink'),
  ('energy-drinks', 'Energy drinks', 'drink')
ON CONFLICT (id) DO NOTHING;
`,
  },
  {
    name: "0007_fibre",
    sql: /* sql */ `
-- Dietary fibre per 100 g/ml (rules 2026.11.5: fibre bonus and carbohydrate quality).
-- Nullable: existing versions simply have no fibre value. Adding a column doesn't change
-- the immutable rows' data, so the product_versions guard is unaffected.
ALTER TABLE product_versions ADD COLUMN IF NOT EXISTS fibre_g double precision;
`,
  },
  {
    name: "0008_foodinfo_source",
    sql: /* sql */ `
-- Products imported from the Foodinfo API (hellofoodinfo.com), under its commercial licence.
-- Kept apart from Open Food Facts so each is attributed correctly.
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_source_check;
ALTER TABLE products ADD CONSTRAINT products_source_check CHECK (source IN ('nutrilens','off','foodinfo'));
ALTER TABLE product_versions DROP CONSTRAINT IF EXISTS product_versions_source_check;
ALTER TABLE product_versions ADD CONSTRAINT product_versions_source_check
  CHECK (source IN ('nutrilens','off','seed','import','submission','foodinfo'));
`,
  },
  {
    name: "0009_label_readings",
    sql: /* sql */ `
-- Readings of label text NutriLens can't read itself (a list in another language, garbled
-- text): the same list in English, from a machine reader, and staff's decision on it.
-- Keyed by a hash of the label text, not by version: versions are immutable, the same text on
-- another version or product has the same reading, and edited text has none.
-- No personal data. status: machine (a suggestion), confirmed (staff checked it against the
-- pack; the product is then read from the English text), rejected (ignored).
CREATE TABLE label_readings (
  text_hash text PRIMARY KEY,
  language text NOT NULL,
  is_ingredient_list boolean NOT NULL,
  ingredients_en text NOT NULL DEFAULT '',
  may_contain_en text NOT NULL DEFAULT '',
  confidence double precision NOT NULL,
  notes text NOT NULL DEFAULT '',
  model text NOT NULL,
  status text NOT NULL DEFAULT 'machine' CHECK (status IN ('machine','confirmed','rejected')),
  -- Staff ids are kept even if the account is later deleted (no FK), as on product_versions.
  reviewed_by uuid,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
`,
  },
  {
    name: "0010_avoid_word_meanings",
    sql: /* sql */ `
-- What the word interpreter said about an avoid word nobody's vocabulary understood
-- ("arachide" is peanut). Kept by the word alone, never by who typed it, so the same word
-- isn't sent to the provider twice and no one can be linked to it. "asked" shows which
-- words people type most: the to-do list for the vocabulary.
CREATE TABLE avoid_word_meanings (
  word text PRIMARY KEY,
  meaning jsonb NOT NULL,
  model text NOT NULL,
  rules_version text NOT NULL,
  asked integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_asked_at timestamptz NOT NULL DEFAULT now()
);
`,
  },
  {
    name: "0011_yoghurt_nuts",
    sql: /* sql */ `
-- Two groups with many products and no home: spoonable yoghurt (yoghurt DRINKS already have a
-- category; they are compared per 100 ml) and nuts. An admin may already have made them: keep theirs.
INSERT INTO categories (id, name, kind) VALUES
  ('yoghurt', 'Yoghurt', 'food'),
  ('nuts', 'Nuts and seeds', 'food')
ON CONFLICT (id) DO NOTHING;
`,
  },
  {
    name: "0012_scope_categories",
    sql: /* sql */ `
-- Cakes and cheese: enough products to compare with each other. Alcohol, supplements and baby
-- food: filed so the app knows what they are, and NOT rated (rules 2026.11.12, scope.ts in the
-- rules package keys on these three ids). An admin may already have made them: keep theirs.
INSERT INTO categories (id, name, kind) VALUES
  ('cakes-pastries', 'Cakes and pastries', 'food'),
  ('cheese', 'Cheese', 'food'),
  ('alcohol', 'Alcoholic drinks', 'drink'),
  ('supplements', 'Supplements and medicines', 'food'),
  ('baby-food', 'Baby food and infant formula', 'food')
ON CONFLICT (id) DO NOTHING;
`,
  },
  {
    name: "0013_fix_plan_label_and_trust",
    sql: /* sql */ `
-- Fix plan 2026-11-25. The rest of the Nigerian label, per version (immutable like the rest of
-- the label): sodium in mg, trans fat, cholesterol, potassium, phosphorus, added sugars,
-- caffeine, alcohol, iron, calcium and folate, all per 100 g/ml (P2-03…P2-13). Existing
-- versions get '{}' (nothing on record), which never counts as zero.
ALTER TABLE product_versions ADD COLUMN IF NOT EXISTS extra jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Facts about the product rather than one label reading, kept on the (mutable) product row so
-- staff can correct them without a new version:
-- nafdac: registration number, proof of legal sale in Nigeria (P2-15, P0-01);
-- countries: where the source database says it is sold, e.g. {"nigeria"} (P1-01);
-- certifications: marks on the pack, e.g. {"halal"} (P2-16);
-- manufacturer, made_in: maker and country of manufacture (P2-17);
-- allergens_reviewed: staff checked the allergen and "may contain" data (P0-08);
-- is_demo: demo or seed data, never searched, compared or offered (P0-06);
-- last_checked_at: when the data was last checked against its source or the pack (P1-10).
ALTER TABLE products ADD COLUMN IF NOT EXISTS nafdac text CHECK (nafdac IS NULL OR length(nafdac) BETWEEN 4 AND 20);
ALTER TABLE products ADD COLUMN IF NOT EXISTS countries jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE products ADD COLUMN IF NOT EXISTS certifications jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE products ADD COLUMN IF NOT EXISTS manufacturer text CHECK (manufacturer IS NULL OR length(manufacturer) <= 200);
ALTER TABLE products ADD COLUMN IF NOT EXISTS made_in text CHECK (made_in IS NULL OR length(made_in) <= 80);
ALTER TABLE products ADD COLUMN IF NOT EXISTS allergens_reviewed boolean NOT NULL DEFAULT false;
ALTER TABLE products ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE products ADD COLUMN IF NOT EXISTS last_checked_at timestamptz;

-- The prototype's demo products and anything seeded as demo data (P0-06).
UPDATE products SET is_demo = true
 WHERE id IN ('noodles','noodlesB','noodlesC','malt','maltB','maltC')
    OR id IN (SELECT product_id FROM product_versions WHERE source = 'seed');

-- Staff-verified products had their allergen data checked with the pack; imports didn't.
UPDATE products p SET allergens_reviewed = true
 WHERE p.status = 'verified'
   AND NOT EXISTS (SELECT 1 FROM product_versions v WHERE v.id = p.current_version_id AND v.review_note LIKE 'Bulk-verified%');

-- Last checked: the live version's review, or when it was created (an import's snapshot date).
UPDATE products p SET last_checked_at = COALESCE(v.reviewed_at, v.created_at)
  FROM product_versions v WHERE v.id = p.current_version_id AND p.last_checked_at IS NULL;
`,
  },
  {
    name: "0014_product_demand",
    sql: /* sql */ `
-- How often each product is scanned or opened, per day (fix plan P1-04: complete the products
-- people actually look up first). A count only: no user, no profile, no result. Kept 400 days.
CREATE TABLE product_demand (
  product_id text NOT NULL,
  day date NOT NULL,
  count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (product_id, day)
);
CREATE INDEX product_demand_day_idx ON product_demand (day);
`,
  },
  {
    name: "0015_origin_confirmed",
    sql: /* sql */ `
-- A reviewer confirmed this record is the product sold in Nigeria, Nigerian recipe (Retest 1 N4):
-- Indomie, Coca-Cola and Aquarina are made here but don't all carry 615 barcodes.
ALTER TABLE products ADD COLUMN IF NOT EXISTS origin_confirmed boolean NOT NULL DEFAULT false;
`,
  },
  {
    name: "0016_log_carbs",
    sql: /* sql */ `
-- Carbohydrate in what people logged (Retest 1 N7: Insights for diabetes and low carb).
ALTER TABLE consumption_logs ADD COLUMN IF NOT EXISTS carbs_g double precision;
`,
  },
  {
    name: "0017_removed_products",
    sql: /* sql */ `
-- Products taken out of the catalogue (clean-up of 2026-11-26: community data with too short an
-- ingredient list). A removed barcode is never imported again from Open Food Facts, Foodinfo or the
-- seed snapshots; it comes back only through Add a product, with pack photos and a reviewer.
CREATE TABLE IF NOT EXISTS removed_products (
  product_id text PRIMARY KEY,
  barcode text,
  name text NOT NULL DEFAULT '',
  reason text NOT NULL,
  export_file text,
  removed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS removed_products_barcode_idx ON removed_products (barcode);
`,
  },
  {
    name: "0018_restored_products",
    sql: /* sql */ `
-- Products put back after the clean-up of 2026-11-26 (task list after Retest 4, A2): the product
-- owner's decision, so a later run of the clean-up leaves them alone. Those with no ingredient
-- list wait for a pack check (A4).
CREATE TABLE IF NOT EXISTS restored_products (
  product_id text PRIMARY KEY,
  barcode text,
  name text NOT NULL DEFAULT '',
  had_ingredients boolean NOT NULL DEFAULT false,
  export_file text,
  restored_at timestamptz NOT NULL DEFAULT now()
);
`,
  },
  {
    name: "0019_self_approval",
    sql: /* sql */ `
-- Pending issues after Retest 4, F1: with one staff account every change stayed pending for
-- ever. An admin may now approve their own change, but only openly: the version is marked
-- self_approved and must carry the reason (review_note, at least 5 characters). The app allows
-- it only when REQUIRE_SECOND_REVIEW is off; this trigger still refuses a silent self-approval.
ALTER TABLE product_versions ADD COLUMN IF NOT EXISTS self_approved boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION product_versions_guard() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  review_cols text[] := ARRAY['status','approved_by','reviewed_at','review_note','self_approved'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'product_versions are immutable';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - review_cols) IS DISTINCT FROM (to_jsonb(OLD) - review_cols) THEN
      RAISE EXCEPTION 'product_versions are immutable; create a new version';
    END IF;
    IF NOT ((OLD.status = 'pending' AND NEW.status IN ('live','rejected'))
         OR (OLD.status = 'live' AND NEW.status = 'superseded'
             AND NEW.approved_by IS NOT DISTINCT FROM OLD.approved_by
             AND NEW.self_approved IS NOT DISTINCT FROM OLD.self_approved)) THEN
      RAISE EXCEPTION 'product_versions: invalid status change % -> %', OLD.status, NEW.status;
    END IF;
  END IF;
  IF NEW.status = 'live' AND NEW.needs_second_review AND NEW.created_by IS NOT NULL THEN
    IF NEW.approved_by IS NULL THEN
      RAISE EXCEPTION 'four-eyes: a second reviewer must approve this version';
    END IF;
    IF NEW.approved_by = NEW.created_by
       AND NOT (NEW.self_approved AND length(trim(coalesce(NEW.review_note, ''))) >= 5) THEN
      RAISE EXCEPTION 'four-eyes: a second reviewer must approve this version (or self-approve with a reason)';
    END IF;
  END IF;
  RETURN NEW;
END $fn$;
`,
  },
  {
    name: "0020_reset_bulk_verified",
    sql: /* sql */ `
-- Fix list 2026-11-28 P0-5: scripts/ops/refresh-verify-off.ts marked products "verified" from
-- Open Food Facts data alone ("No pack check, no second reviewer"), so the launch gate counted 44
-- verified while coverage counted 0 checked against a pack. Verified means a pack check and a
-- second reviewer: those products go back to unverified. Their versions are left as they are
-- (immutable); the review note still marks them as auto-checked, which the app shows.
WITH reset AS (
  UPDATE products p
     SET status = 'unverified', updated_at = now()
    FROM product_versions v
   WHERE v.id = p.current_version_id
     AND p.status = 'verified'
     AND (v.review_note ILIKE 'Bulk-verified%' OR v.review_note ILIKE 'Auto-checked in bulk%')
  RETURNING p.id
)
INSERT INTO audit_log (actor_id, action, target, metadata)
SELECT NULL, 'catalogue.bulk_verified_reset', 'catalogue',
       jsonb_build_object('count', count(*), 'reason', 'Bulk-verified from Open Food Facts with no pack check (fix list 2026-11-28 P0-5)')
  FROM reset
HAVING count(*) > 0;
`,
  },
  {
    name: "0021_product_image",
    sql: /* sql */ `
-- 2026-12-02: the pack picture an outside source gives (Foodinfo), as a link to its own host.
ALTER TABLE products ADD COLUMN IF NOT EXISTS image_url text;
`,
  },
  {
    name: "0022_recommender",
    sql: /* sql */ `
-- 2026-12-05: the learned recommender (docs/recommender.md). The rules engine still decides which
-- products may be offered; these tables only feed and record the ORDER they are offered in.

-- Learned neighbours, written by the Python nightly job. Catalogue data, nothing personal.
CREATE TABLE product_neighbours (
  product_id    text NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  neighbour_id  text NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  similarity    real NOT NULL CHECK (similarity BETWEEN -1 AND 1),
  rank          smallint NOT NULL CHECK (rank BETWEEN 1 AND 50),
  model_version text NOT NULL,
  PRIMARY KEY (product_id, neighbour_id),
  CHECK (product_id <> neighbour_id)
);
CREATE INDEX product_neighbours_rank_idx ON product_neighbours (product_id, rank);

-- Model registry: at most one live model of each kind.
CREATE TABLE rec_models (
  version    text PRIMARY KEY,
  kind       text NOT NULL CHECK (kind IN ('substitutes','ranker','taste')),
  status     text NOT NULL DEFAULT 'candidate' CHECK (status IN ('candidate','live','retired')),
  metrics    jsonb NOT NULL DEFAULT '{}',
  trained_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX rec_models_one_live ON rec_models (kind) WHERE status = 'live';

-- Graded judgments from staff. profile_key is an audit profile name, never a real person's
-- profile. rater_id has no foreign key, like product_versions.created_by: a staff member who
-- deletes their account must not be blocked by, or take with them, the judgments they made.
CREATE TABLE rec_judgments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rater_id     uuid NOT NULL,
  profile_key  text NOT NULL,
  product_id   text NOT NULL,
  candidate_id text NOT NULL,
  grade        smallint NOT NULL CHECK (grade BETWEEN 0 AND 3),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rater_id, profile_key, product_id, candidate_id)
);
CREATE INDEX rec_judgments_pair_idx ON rec_judgments (profile_key, product_id, candidate_id);

-- What a consenting person was shown and did. Personal data: owner-only, deleted with the
-- account, with the scan, and when the consent is withdrawn.
CREATE TABLE rec_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scan_id       uuid REFERENCES scans(id) ON DELETE CASCADE,
  impression_id uuid NOT NULL,
  product_id    text NOT NULL,
  candidate_id  text NOT NULL,
  position      smallint NOT NULL CHECK (position BETWEEN 1 AND 10),
  event         text NOT NULL CHECK (event IN ('shown','tapped','compared','saved','eaten')),
  ranker        text NOT NULL,
  shuffled      boolean NOT NULL DEFAULT false,
  features_enc  text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (impression_id, candidate_id, event)
);
CREATE INDEX rec_events_user_idx ON rec_events (user_id, created_at);
-- UPDATE is for key rotation only (rekey-core.ts re-encrypts features_enc).
GRANT SELECT, INSERT, UPDATE, DELETE ON rec_events TO nutrilens_app;
ALTER TABLE rec_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE rec_events FORCE ROW LEVEL SECURITY;
CREATE POLICY rec_events_access ON rec_events
  USING (user_id = app_user_id() OR app_is_system())
  WITH CHECK (user_id = app_user_id());

-- A second, separate consent.
ALTER TABLE consents DROP CONSTRAINT IF EXISTS consents_purpose_check;
ALTER TABLE consents ADD CONSTRAINT consents_purpose_check
  CHECK (purpose IN ('health_data','recommendation_training'));

-- Foodinfo fields the models use: its own subcategory, and its processing grade (NOVA) as it
-- states it ("Ultra-processed"). The grade is already in the import note of every Foodinfo
-- record, so existing rows are filled from there; the subcategory fills in as the daily sync
-- walks the list.
ALTER TABLE products ADD COLUMN IF NOT EXISTS source_category text;
ALTER TABLE products ADD COLUMN IF NOT EXISTS processing_grade text;
UPDATE products p
   SET processing_grade = g.grade
  FROM (
    SELECT v.id, max(substring(n.note FROM '^Foodinfo''s processing grade [(]NOVA[)]: (.+)[.]$')) AS grade
      FROM product_versions v, jsonb_array_elements_text(v.notes) AS n(note)
     WHERE n.note LIKE 'Foodinfo''s processing grade (NOVA): %'
     GROUP BY v.id
  ) g
 WHERE g.id = p.current_version_id AND p.source = 'foodinfo' AND p.processing_grade IS NULL AND g.grade IS NOT NULL;

-- Roles for the Python side. Neither can read a personal table.
DO $$ BEGIN CREATE ROLE nutrilens_rec_ro NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE nutrilens_rec_jobs NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
GRANT USAGE ON SCHEMA public TO nutrilens_rec_ro, nutrilens_rec_jobs;
GRANT SELECT ON categories, products, product_versions, product_demand, product_neighbours, rec_models
  TO nutrilens_rec_ro, nutrilens_rec_jobs;
GRANT INSERT, UPDATE, DELETE ON product_neighbours, rec_models TO nutrilens_rec_jobs;
GRANT SELECT ON product_neighbours, rec_models TO nutrilens_app;
`,
  },
  {
    name: "0023_product_rechecks",
    sql: /* sql */ `
-- Products whose record differs from its source, or can't be right, as found by
-- scripts/ops/reverify-products.ts. They go to the top of the verification queue with what was
-- found. A flag belongs to one product version: a staff fix or verify makes a new version and
-- so clears it. Staff can also dismiss it (the source was the one that was wrong). No personal data.
CREATE TABLE IF NOT EXISTS product_rechecks (
  product_id   text PRIMARY KEY,
  version_id   uuid NOT NULL,
  severity     text NOT NULL CHECK (severity IN ('high','medium')),
  findings     jsonb NOT NULL DEFAULT '[]'::jsonb,
  report_date  date NOT NULL,
  flagged_at   timestamptz NOT NULL DEFAULT now(),
  dismissed_at timestamptz,
  dismissed_by uuid,
  dismiss_note text
);
`,
  },
  {
    name: "0024_log_fat",
    sql: /* sql */ `
-- Fat and saturated fat in what people logged (food tracking, 2026-12-05): the food log warns
-- when they go over a daily target. Older entries are worked out from the product when shown.
ALTER TABLE consumption_logs ADD COLUMN IF NOT EXISTS fat_g double precision;
ALTER TABLE consumption_logs ADD COLUMN IF NOT EXISTS saturates_g double precision;
`,
  },
  {
    name: "0025_powders_are_food",
    sql: /* sql */ `
-- Fix list 2026-11-28 P1-6: "Chocolate and malted drink powders" was created as a drink
-- category (per 100 ml), so a product filed there by hand started as a drink and a powder's
-- 52.7 g of sugar looked impossible (the Nigerian Milo stayed "Data under review"). Powders are
-- labelled per 100 g. Existing versions are immutable: the app reads a powder's panel in this
-- category as a food (toProduct), and the next staff edit stores it that way.
UPDATE categories SET kind = 'food' WHERE id = 'chocolate-drinks' AND kind = 'drink';
`,
  },
  {
    name: "0026_reset_unproven_verified",
    sql: /* sql */ `
-- Priority fix list 2026-12-10, item 5: "Checked against pack" stood on Open Food Facts records
-- with foreign barcodes (Coca-Cola 5449000664686, Indomie Cup 0089686122015) and on drinks whose
-- pages still said "Unit assumed". Those marks were set before the pack check refused them
-- (packCheckProblems in apps/web/src/server/catalogue-admin.ts). The same two tests, on what
-- is already marked: such a product goes back to unverified, until someone checks a pack bought
-- in Nigeria. Versions are left as they are (immutable). The same query, as a dry run with the
-- list of records: scripts/ops/reset-unproven-verified.ts.
WITH reset AS (
  UPDATE products p
     SET status = 'unverified', updated_at = now()
    FROM product_versions v
   WHERE v.id = p.current_version_id
     AND p.status = 'verified'
     AND p.merged_into_id IS NULL
     AND NOT p.is_demo
     AND (
       (v.kind = 'drink' AND v.label_basis = '100g')
       OR (
         p.source = 'off'
         AND NOT (p.barcode LIKE '615%' AND length(p.barcode) = 13)
         AND NOT (coalesce(p.nafdac, '') ~* '^[A-Z0-9]{2}\\s?-\\s?[0-9]{3,6}[A-Z]?$')
         AND NOT p.origin_confirmed
       )
     )
  RETURNING p.id
)
INSERT INTO audit_log (actor_id, action, target, metadata)
SELECT NULL, 'catalogue.unproven_verified_reset', 'catalogue',
       jsonb_build_object('count', count(*), 'ids', jsonb_agg(id), 'reason', 'Marked as checked against the pack with an assumed unit or no proof of the Nigerian product (priority fix list 2026-12-10, item 5)')
  FROM reset
HAVING count(*) > 0;
`,
  },
  {
    name: "0027_confirm_email_tokens",
    sql: /* sql */ `
-- Registration emails (2026-12-21): accounts made by direct sign-up (SIMPLE_AUTH) have an email
-- nobody confirmed, so they can't get a reset link or alert emails. 'confirm_email' is the link
-- that confirms the address of an account that already exists (user_id set); 'verify_email'
-- stays the link that creates an account.
ALTER TABLE auth_tokens DROP CONSTRAINT IF EXISTS auth_tokens_kind_check;
ALTER TABLE auth_tokens ADD CONSTRAINT auth_tokens_kind_check
  CHECK (kind IN ('verify_email','reset_password','phone_otp','confirm_email'));
`,
  },
  {
    name: "0028_ai_advice_and_people",
    sql: /* sql */ `
-- Personal nutrition AI (2026-12-23).
-- 'ai_advice': a third, separate opt-in. Only with it are a person's profile, daily limits and
-- food log sent to the AI provider to write advice for them.
ALTER TABLE consents DROP CONSTRAINT IF EXISTS consents_purpose_check;
ALTER TABLE consents ADD CONSTRAINT consents_purpose_check
  CHECK (purpose IN ('health_data','recommendation_training','ai_advice'));
-- "Who do you shop for?": a log entry can belong to one of the people an account shops for.
-- Their names and needs live in the encrypted health profile; this is only the id. Null: the
-- account holder, as every entry before this was.
ALTER TABLE consumption_logs ADD COLUMN IF NOT EXISTS person_id uuid;
`,
  },
  {
    name: "0029_product_research",
    sql: /* sql */ `
-- What a web search found about a product (2026-12-27), so one search serves everyone for 30
-- days. About products only: never who asked. A name somebody typed is kept as a hash.
CREATE TABLE IF NOT EXISTS product_research (
  key         text PRIMARY KEY,
  result      jsonb NOT NULL,
  searched_at timestamptz NOT NULL DEFAULT now()
);
`,
  },
  {
    name: "0030_fresh_start",
    sql: /* sql */ `
-- The product owner's decisions of 2026-12-27.
-- 1. History starts empty with the new ratings: stored results were made by the old rules and
--    would contradict what the same product says today. What people logged as eaten, their saved
--    products and their profiles stay (a log entry only loses its link to the old result).
SELECT set_config('app.system', 'on', true);
DELETE FROM notifications WHERE href LIKE '/scans/%';
DELETE FROM scans;
-- 2. No alcohol in the catalogue: NutriLens is about health and nutrition. Versions can't be
--    deleted, so the products are removed the way the clean-ups do it: found nowhere, never
--    imported again.
INSERT INTO removed_products (product_id, barcode, name, reason)
  SELECT p.id, p.barcode, coalesce(v.name, ''), 'alcohol'
  FROM products p LEFT JOIN product_versions v ON v.id = p.current_version_id
  WHERE p.category_id = 'alcohol'
  ON CONFLICT (product_id) DO UPDATE SET reason = 'alcohol';
DELETE FROM restored_products WHERE product_id IN (SELECT id FROM products WHERE category_id = 'alcohol');
DELETE FROM saved_products WHERE product_id IN (SELECT id FROM products WHERE category_id = 'alcohol');
DELETE FROM offers WHERE product_id IN (SELECT id FROM products WHERE category_id = 'alcohol');
DELETE FROM product_demand WHERE product_id IN (SELECT id FROM products WHERE category_id = 'alcohol');
UPDATE products SET status = 'rejected', updated_at = now() WHERE category_id = 'alcohol' AND status <> 'rejected';
SELECT set_config('app.system', '', true);
`,
  },
  {
    name: "0031_product_description",
    sql: /* sql */ `
-- What the product is, in a sentence ("Toasted corn flakes eaten with milk."), for the product
-- page (owner's working set of 2026-12-29). A fact about the product like its maker, so it sits
-- on the product, not on a version.
ALTER TABLE products ADD COLUMN IF NOT EXISTS description text;
`,
  },
];
