export interface D1TrialReminderStatus {
  ok: boolean;
  trial_active?: boolean;
  is_expired?: boolean;
  trial_ends_at?: number;
  server_time?: number;
  time_remaining_ms?: number;
}
export interface TrialReminderWindow { daysRemaining: number; hoursRemaining: number }

/** Derive reminder timing only from authoritative D1 status; unavailable states fail closed. */
export function getTrialReminderWindow(status: D1TrialReminderStatus, fallbackNow = Date.now()): TrialReminderWindow | null {
  if (!status.ok || status.trial_active !== true || status.is_expired === true) return null;
  const now = Number.isFinite(status.server_time) ? Number(status.server_time) : fallbackNow;
  const remainingMs = Number.isFinite(status.time_remaining_ms)
    ? Number(status.time_remaining_ms)
    : Number(status.trial_ends_at) - now;
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return null;
  return {
    daysRemaining: Math.floor(remainingMs / (24 * 60 * 60 * 1000)),
    hoursRemaining: Math.floor(remainingMs / (60 * 60 * 1000)),
  };
}
