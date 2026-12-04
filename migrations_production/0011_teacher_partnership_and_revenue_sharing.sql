-- Cloudflare D1 Migration: 0011_teacher_partnership_and_revenue_sharing.sql
-- ZANA PATCH 001: Teacher Partnership, Student Attribution, Commission Ledger & Payout Foundation

-- 1. Teacher Partners
CREATE TABLE IF NOT EXISTS teacher_partners (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  phone TEXT,
  school_name TEXT,
  subject_specialty TEXT,
  referral_code TEXT NOT NULL UNIQUE,
  referral_link TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'suspended')),
  total_students INTEGER NOT NULL DEFAULT 0,
  active_students INTEGER NOT NULL DEFAULT 0,
  total_commission INTEGER NOT NULL DEFAULT 0,
  available_balance INTEGER NOT NULL DEFAULT 0,
  pending_balance INTEGER NOT NULL DEFAULT 0,
  paid_balance INTEGER NOT NULL DEFAULT 0,
  rejection_reason TEXT,
  reviewed_by TEXT,
  created_at INTEGER NOT NULL,
  approved_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_teacher_partners_referral_code_nocase
  ON teacher_partners(LOWER(TRIM(referral_code)));
CREATE INDEX IF NOT EXISTS idx_teacher_partners_status
  ON teacher_partners(status);
CREATE INDEX IF NOT EXISTS idx_teacher_partners_user_id
  ON teacher_partners(user_id);

-- 2. Student Attributions (strictly one active teacher attribution per student)
CREATE TABLE IF NOT EXISTS student_attributions (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL UNIQUE,
  teacher_id TEXT NOT NULL REFERENCES teacher_partners(id) ON DELETE RESTRICT,
  referral_code TEXT NOT NULL,
  attributed_at INTEGER NOT NULL,
  attribution_status TEXT NOT NULL DEFAULT 'active' CHECK (attribution_status IN ('active', 'inactive')),
  source TEXT NOT NULL DEFAULT 'link' CHECK (source IN ('link', 'manual', 'registration')),
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_student_attributions_teacher_id
  ON student_attributions(teacher_id);
CREATE INDEX IF NOT EXISTS idx_student_attributions_status
  ON student_attributions(attribution_status);

-- Enforce immutability of teacher attribution once committed
CREATE TRIGGER IF NOT EXISTS trg_prevent_student_attribution_teacher_change
BEFORE UPDATE ON student_attributions
WHEN NEW.teacher_id != OLD.teacher_id OR NEW.student_id != OLD.student_id
BEGIN
  SELECT RAISE(FAIL, 'STUDENT_ATTRIBUTION_IMMUTABLE: Referring teacher cannot be overwritten once committed.');
END;

CREATE TRIGGER IF NOT EXISTS trg_prevent_student_attribution_delete
BEFORE DELETE ON student_attributions
BEGIN
  SELECT RAISE(FAIL, 'STUDENT_ATTRIBUTION_IMMUTABLE: Student attributions cannot be deleted.');
END;

-- 3. Teacher Payouts (created before commission_ledger FK reference)
CREATE TABLE IF NOT EXISTS teacher_payouts (
  id TEXT PRIMARY KEY,
  teacher_id TEXT NOT NULL REFERENCES teacher_partners(id) ON DELETE RESTRICT,
  amount INTEGER NOT NULL CHECK (amount >= 25000),
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'paid', 'rejected')),
  accounting_month TEXT NOT NULL,
  admin_id TEXT,
  admin_email TEXT,
  transaction_reference TEXT,
  notes TEXT,
  requested_at INTEGER NOT NULL,
  processed_at INTEGER,
  paid_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_teacher_payouts_teacher_id
  ON teacher_payouts(teacher_id);
CREATE INDEX IF NOT EXISTS idx_teacher_payouts_status
  ON teacher_payouts(status);
CREATE INDEX IF NOT EXISTS idx_teacher_payouts_month
  ON teacher_payouts(accounting_month);

-- 4. Commission Ledger (auditable, integer IQD amounts, idempotent by payment_id)
CREATE TABLE IF NOT EXISTS commission_ledger (
  id TEXT PRIMARY KEY,
  teacher_id TEXT NOT NULL REFERENCES teacher_partners(id) ON DELETE RESTRICT,
  student_id TEXT NOT NULL,
  subscription_id TEXT NOT NULL,
  payment_id TEXT NOT NULL UNIQUE,
  plan_type TEXT NOT NULL CHECK (plan_type IN ('monthly', 'annual')),
  gross_amount INTEGER NOT NULL CHECK (gross_amount > 0),
  teacher_commission INTEGER NOT NULL CHECK (teacher_commission >= 0),
  platform_revenue INTEGER NOT NULL CHECK (platform_revenue >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'payable', 'paid', 'reversed')),
  payout_id TEXT REFERENCES teacher_payouts(id) ON DELETE RESTRICT,
  reversal_reason TEXT,
  reversed_at INTEGER,
  available_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_commission_ledger_teacher_id
  ON commission_ledger(teacher_id);
CREATE INDEX IF NOT EXISTS idx_commission_ledger_student_id
  ON commission_ledger(student_id);
CREATE INDEX IF NOT EXISTS idx_commission_ledger_status_available
  ON commission_ledger(status, available_at);
CREATE INDEX IF NOT EXISTS idx_commission_ledger_payout_id
  ON commission_ledger(payout_id);

-- Protect commission ledger against deletion or tampering with financial amounts/identities
CREATE TRIGGER IF NOT EXISTS trg_prevent_commission_ledger_delete
BEFORE DELETE ON commission_ledger
BEGIN
  SELECT RAISE(FAIL, 'COMMISSION_LEDGER_IMMUTABLE: Deletions are strictly prohibited on commission_ledger.');
END;

CREATE TRIGGER IF NOT EXISTS trg_prevent_commission_amount_mutation
BEFORE UPDATE ON commission_ledger
WHEN NEW.gross_amount != OLD.gross_amount
  OR NEW.teacher_commission != OLD.teacher_commission
  OR NEW.platform_revenue != OLD.platform_revenue
  OR NEW.payment_id != OLD.payment_id
  OR NEW.teacher_id != OLD.teacher_id
  OR NEW.student_id != OLD.student_id
BEGIN
  SELECT RAISE(FAIL, 'COMMISSION_LEDGER_IMMUTABLE: Monetary amounts and identities cannot be modified.');
END;
