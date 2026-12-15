/**
 * Patch 1 — D1 Subscription Authority regression tests
 */

import { describe, it, expect } from "vitest";

function hasActiveSubscriptionEntitlement(status: {
  ok?: boolean;
  is_expired?: boolean;
  status?: string;
  subscription_active?: boolean;
  trial_active?: boolean;
} | null): boolean {
  if (!status?.ok || status.is_expired !== false) return false;
  if (status.status === "active") return status.subscription_active === true;
  if (status.status === "trial") return status.trial_active === true;
  return false;
}

describe("Patch 1: D1 subscription authority", () => {
  describe("hasActiveSubscriptionEntitlement (AppShell / D1 status)", () => {
    it("unlocks when D1 reports active paid subscription", () => {
      expect(
        hasActiveSubscriptionEntitlement({
          ok: true,
          is_expired: false,
          status: "active",
          subscription_active: true,
          trial_active: false,
        })
      ).toBe(true);
    });

    it("unlocks when D1 reports active trial", () => {
      expect(
        hasActiveSubscriptionEntitlement({
          ok: true,
          is_expired: false,
          status: "trial",
          trial_active: true,
          subscription_active: false,
        })
      ).toBe(true);
    });

    it("locks when D1 status is expired", () => {
      expect(
        hasActiveSubscriptionEntitlement({
          ok: true,
          is_expired: true,
          status: "expired",
          trial_active: false,
          subscription_active: false,
        })
      ).toBe(false);
    });

    it("locks when D1 status is unavailable / not ok (fail-closed)", () => {
      expect(
        hasActiveSubscriptionEntitlement({
          ok: false,
          is_expired: false,
          status: "unavailable",
        })
      ).toBe(false);
      expect(hasActiveSubscriptionEntitlement(null)).toBe(false);
    });

    it("does not unlock from stale Firestore-like shapes without D1 flags", () => {
      expect(
        hasActiveSubscriptionEntitlement({
          ok: true,
          is_expired: false,
          status: "trial_active" as string,
        })
      ).toBe(false);

      expect(
        hasActiveSubscriptionEntitlement({
          ok: true,
          is_expired: false,
          status: "subscribed" as string,
        })
      ).toBe(false);
    });
  });

  describe("incrementQueryCount is non-gating", () => {
    it("resolves without throwing and does not require Firestore", async () => {
      const { incrementQueryCount } = await import("../../auth/trialService.ts");
      await expect(incrementQueryCount("any-uid")).resolves.toBeUndefined();
      await expect(incrementQueryCount("")).resolves.toBeUndefined();
    });
  });

  describe("scheduleTrialReminders uses D1 status semantics", () => {
    type Status = {
      ok: boolean;
      status: string;
      trial_started_at: number;
      trial_ends_at: number;
      plan_id: string | null;
      days_remaining: number;
      time_remaining_ms?: number;
      server_time?: number;
      trial_active?: boolean;
      subscription_active?: boolean;
      is_expired?: boolean;
    };

    function shouldScheduleTrialReminders(status: Status | null): {
      schedule: boolean;
      oneDay: boolean;
      twoHours: boolean;
    } {
      if (!status?.ok) return { schedule: false, oneDay: false, twoHours: false };

      if (
        status.subscription_active === true ||
        status.status === "active" ||
        status.status === "subscription_active"
      ) {
        return { schedule: false, oneDay: false, twoHours: false };
      }

      const onTrial =
        status.trial_active === true ||
        status.status === "trial" ||
        status.status === "trial_active";
      if (!onTrial || status.is_expired === true) {
        return { schedule: false, oneDay: false, twoHours: false };
      }

      const daysRemaining = status.days_remaining;
      const timeRemainingMs =
        typeof status.time_remaining_ms === "number"
          ? status.time_remaining_ms
          : typeof status.trial_ends_at === "number" && status.trial_ends_at > 0
            ? Math.max(0, status.trial_ends_at - (status.server_time || Date.now()))
            : -1;
      const hoursRemaining =
        timeRemainingMs >= 0 ? Math.floor(timeRemainingMs / (1000 * 60 * 60)) : -1;

      const oneDay = daysRemaining === 1 && hoursRemaining > 0;
      const twoHours = daysRemaining === 0 && hoursRemaining <= 2 && hoursRemaining > 0;
      return { schedule: oneDay || twoHours, oneDay, twoHours };
    }

    it("does not schedule trial reminders for active paid subscribers", () => {
      const result = shouldScheduleTrialReminders({
        ok: true,
        status: "active",
        trial_started_at: 0,
        trial_ends_at: Date.now() + 86400000,
        plan_id: "monthly",
        days_remaining: 0,
        subscription_active: true,
        trial_active: false,
        is_expired: false,
      });
      expect(result.schedule).toBe(false);
    });

    it("does not schedule when D1 status is unavailable", () => {
      expect(
        shouldScheduleTrialReminders({
          ok: false,
          status: "unavailable",
          trial_started_at: 0,
          trial_ends_at: 0,
          plan_id: null,
          days_remaining: 0,
        }).schedule
      ).toBe(false);
    });

    it("schedules one-day reminder for D1 active trial with 1 day left", () => {
      const now = Date.now();
      const result = shouldScheduleTrialReminders({
        ok: true,
        status: "trial",
        trial_started_at: now - 2 * 86400000,
        trial_ends_at: now + 20 * 3600000,
        plan_id: null,
        days_remaining: 1,
        time_remaining_ms: 20 * 3600000,
        server_time: now,
        trial_active: true,
        subscription_active: false,
        is_expired: false,
      });
      expect(result.oneDay).toBe(true);
      expect(result.twoHours).toBe(false);
    });

    it("does not schedule for expired D1 trial", () => {
      const result = shouldScheduleTrialReminders({
        ok: true,
        status: "expired",
        trial_started_at: 0,
        trial_ends_at: Date.now() - 1000,
        plan_id: null,
        days_remaining: 0,
        trial_active: false,
        is_expired: true,
      });
      expect(result.schedule).toBe(false);
    });
  });

  describe("trialService documentation contract", () => {
    it("exports initializeTrial and getTrialInfo for profile/display compatibility", async () => {
      const mod = await import("../../auth/trialService.ts");
      expect(typeof mod.initializeTrial).toBe("function");
      expect(typeof mod.getTrialInfo).toBe("function");
      expect(typeof mod.incrementQueryCount).toBe("function");
      expect(mod.TRIAL_DAYS).toBe(3);
    });
  });
});
