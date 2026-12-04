-- Cloudflare D1 Migration: 0012_commission_automation_and_payout_audit.sql
-- ZANA PATCH 002: Commission Automation, Payout Reservation, Audit Trail & Scheduled Job Tracking
-- Builds on 0011_teacher_partnership_and_revenue_sharing.sql without modifying it.

-- 1. Add reserved_balance tracking column to teacher_partners
ALTER TABLE teacher_partners ADD COLUMN reserved_balance INTEGER NOT NULL DEFAULT 0;

-- 2. Index for atomic FIFO reservation of unreserved payable commissions
CREATE INDEX IF NOT EXISTS idx_commission_ledger_payable_unreserved
  ON commission_ledger(teacher_id, status, payout_id, created_at);

-- 3. Enforce immutability of paid payouts at the database level
CREATE TRIGGER IF NOT EXISTS trg_prevent_paid_payout_mutation
BEFORE UPDATE ON teacher_payouts
WHEN OLD.status = 'paid' AND (
  NEW.status != 'paid'
  OR NEW.amount != OLD.amount
  OR NEW.teacher_id != OLD.teacher_id
  OR COALESCE(NEW.transaction_reference, '') != COALESCE(OLD.transaction_reference, '')
  OR COALESCE(NEW.paid_at, 0) != COALESCE(OLD.paid_at, 0)
)
BEGIN
  SELECT RAISE(FAIL, 'PAID_PAYOUT_IMMUTABLE: A paid payout cannot be modified.');
END;

-- 4. Append-only Partnership Financial Audit Log
CREATE TABLE IF NOT EXISTS partnership_audit_log (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  actor_id TEXT,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('teacher', 'admin', 'system')),
  teacher_id TEXT,
  payout_id TEXT,
  commission_id TEXT,
  previous_status TEXT,
  new_status TEXT,
  metadata_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_partnership_audit_log_created
  ON partnership_audit_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_partnership_audit_log_teacher
  ON partnership_audit_log(teacher_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_partnership_audit_log_payout
  ON partnership_audit_log(payout_id);

CREATE TRIGGER IF NOT EXISTS trg_prevent_partnership_audit_update
BEFORE UPDATE ON partnership_audit_log
BEGIN
  SELECT RAISE(FAIL, 'PARTNERSHIP_AUDIT_IMMUTABLE: Audit records cannot be modified.');
END;

CREATE TRIGGER IF NOT EXISTS trg_prevent_partnership_audit_delete
BEFORE DELETE ON partnership_audit_log
BEGIN
  SELECT RAISE(FAIL, 'PARTNERSHIP_AUDIT_IMMUTABLE: Audit records cannot be deleted.');
END;

-- 5. Scheduled Job Execution Log (for Cloudflare Worker Cron monitoring)
CREATE TABLE IF NOT EXISTS scheduled_job_runs (
  id TEXT PRIMARY KEY,
  job_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'partial_failure', 'failed')),
  processed_count INTEGER NOT NULL DEFAULT 0,
  released_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  error_summary TEXT,
  started_at INTEGER NOT NULL,
  completed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_scheduled_job_runs_job_started
  ON scheduled_job_runs(job_name, started_at DESC);
