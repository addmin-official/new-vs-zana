-- ZANA browser push subscriptions.
-- A row is created only after the authenticated student explicitly grants browser permission.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  user_agent TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_daily_reminder_date TEXT
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_student
  ON push_subscriptions(student_id, enabled);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_enabled
  ON push_subscriptions(enabled, updated_at);
