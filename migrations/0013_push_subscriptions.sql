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


-- Auditable, administrator-initiated push campaigns.
CREATE TABLE IF NOT EXISTS notification_campaigns (
  id TEXT PRIMARY KEY,
  created_by TEXT NOT NULL,
  audience TEXT NOT NULL CHECK (audience IN ('all_opted_in', 'trial_or_expired', 'active_subscribers')),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  action_url TEXT,
  created_at INTEGER NOT NULL,
  device_count INTEGER NOT NULL DEFAULT 0,
  delivered_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_notification_campaigns_created
  ON notification_campaigns(created_at DESC);


-- Separate opt-in for product updates and subscription offers.
ALTER TABLE notification_preferences
  ADD COLUMN marketing_enabled INTEGER NOT NULL DEFAULT 0;
