import test, { describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getTrialReminderWindow } from "../notifications/trialReminder.ts";

describe("D1 subscription authority for trial reminders", () => {
  test("derives reminder timing from D1 server status", () => {
    assert.deepEqual(getTrialReminderWindow({ ok: true, trial_active: true, is_expired: false, server_time: 1_700_000_000_000, time_remaining_ms: 25 * 60 * 60 * 1000 }), { daysRemaining: 1, hoursRemaining: 25 });
  });
  test("fails closed for unavailable, expired, paid, or elapsed trials", () => {
    assert.equal(getTrialReminderWindow({ ok: false, trial_active: true }), null);
    assert.equal(getTrialReminderWindow({ ok: true, trial_active: false }), null);
    assert.equal(getTrialReminderWindow({ ok: true, trial_active: true, is_expired: true }), null);
    assert.equal(getTrialReminderWindow({ ok: true, trial_active: true, trial_ends_at: 900, server_time: 1_000 }), null);
  });
  test("notification scheduling never reads Firestore trial state", () => {
    const source = readFileSync(new URL("../notifications/notificationEngine.ts", import.meta.url), "utf8");
    assert.match(source, /getSubscriptionStatus/);
    assert.match(source, /getTrialReminderWindow/);
    assert.doesNotMatch(source, /getTrialInfo/);
  });
  test("Firestore bootstrap writes metadata only, not entitlement or query quotas", () => {
    const source = readFileSync(new URL("../auth/trialService.ts", import.meta.url), "utf8");
    assert.match(source, /trialStartedAt/);
    assert.match(source, /trialExpiresAt/);
    assert.doesNotMatch(source, /subscriptionStatus|queriesUsedToday|queriesResetDate|incrementQueryCount|canQuery/);
  });
});
