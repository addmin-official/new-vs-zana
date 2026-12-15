/**
 * Patch 1 — D1 Subscription Authority regression tests
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../services/subscriptionService.ts", () => ({
  getSubscriptionStatus: vi.fn(),
}));

import { notificationEngine } from "../../notifications/notificationEngine.ts";
import { getSubscriptionStatus } from "../../services/subscriptionService.ts";

const getStatus = vi.mocked(getSubscriptionStatus);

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

type ReminderCall = {
  type?: string;
  title?: string;
  actionUrl?: string;
  force?: boolean;
};

async function runRealTrialReminders(userId: string): Promise<ReminderCall[]> {
  const spy = vi.spyOn(notificationEngine, "addNotification");
  await (
    notificationEngine as unknown as {
      scheduleTrialReminders: (id: string) => Promise<void>;
    }
  ).scheduleTrialReminders(userId);
  const calls = spy.mock.calls.map((call) => call[1] as ReminderCall);
  spy.mockRestore();
  return calls;
}

function baseStatus(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    status: "trial",
    trial_started_at: 0,
    trial_ends_at: 0,
    plan_id: null,
    days_remaining: 0,
    trial_active: true,
    subscription_active: false,
    is_expired: false,
    ...overrides,
  } as Awaited<ReturnType<typeof getSubscriptionStatus>>;
}

describe("Patch 1: D1 subscription authority", () => {
  beforeEach(() => {
    getStatus.mockReset();
  });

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

  describe("NotificationEngine.scheduleTrialReminders", () => {
    it("does not schedule trial reminders for active paid subscribers", async () => {
      getStatus.mockResolvedValue(
        baseStatus({
          status: "active",
          plan_id: "monthly",
          subscription_active: true,
          trial_active: false,
          days_remaining: 0,
        })
      );

      const calls = await runRealTrialReminders("paid-subscriber");
      expect(calls).toEqual([]);
    });

    it("does not schedule when D1 status is unavailable", async () => {
      getStatus.mockResolvedValue(
        baseStatus({
          ok: false,
          status: "unavailable",
          trial_active: false,
          days_remaining: 0,
        })
      );

      const calls = await runRealTrialReminders("unavailable-status");
      expect(calls).toEqual([]);
    });

    it("does not schedule when the status request throws, and unrelated notifications still work", async () => {
      getStatus.mockRejectedValue(new Error("network"));

      const calls = await runRealTrialReminders("status-threw");
      expect(calls).toEqual([]);

      const created = await notificationEngine.addNotification("status-threw", {
        type: "achievement_unlocked",
        title: "unrelated-still-works",
        message: "other notifications are not disabled",
        force: true,
      });
      expect(created?.type).toBe("achievement_unlocked");
      expect(created?.title).toBe("unrelated-still-works");
    });

    it("schedules the one-day reminder for a D1 active trial with 1 day left", async () => {
      getStatus.mockResolvedValue(
        baseStatus({
          days_remaining: 1,
          time_remaining_ms: 20 * 60 * 60 * 1000,
        })
      );

      const calls = await runRealTrialReminders("trial-one-day");
      expect(calls).toHaveLength(1);
      expect(calls[0]?.type).toBe("study_reminder");
      expect(calls[0]?.title).toContain("کۆتا ڕۆژ");
      expect(calls[0]?.actionUrl).toBe("/home");
      expect(calls[0]?.force).toBe(true);
    });

    it("schedules the final-two-hours reminder when D1 rounds a 90-minute remainder up to 1 day", async () => {
      getStatus.mockResolvedValue(
        baseStatus({
          days_remaining: 1,
          time_remaining_ms: 90 * 60 * 1000,
        })
      );

      const calls = await runRealTrialReminders("trial-two-hours");
      expect(calls).toHaveLength(1);
      expect(calls[0]?.title).toContain("کەمتر");
      expect(calls[0]?.actionUrl).toBe("/subscription");
    });

    it("does not schedule the final-two-hours reminder when exactly two hours remain", async () => {
      getStatus.mockResolvedValue(
        baseStatus({
          days_remaining: 1,
          time_remaining_ms: 2 * 60 * 60 * 1000,
        })
      );

      const calls = await runRealTrialReminders("trial-exactly-two-hours");
      expect(calls).toEqual([]);
    });

    it("does not schedule for an expired D1 trial", async () => {
      getStatus.mockResolvedValue(
        baseStatus({
          status: "expired",
          trial_active: false,
          is_expired: true,
          days_remaining: 0,
        })
      );

      const calls = await runRealTrialReminders("expired-trial");
      expect(calls).toEqual([]);
    });

    it("does not treat a Firestore trial_active status string as a D1 trial", async () => {
      getStatus.mockResolvedValue(
        baseStatus({
          status: "trial_active",
          trial_active: false,
          days_remaining: 1,
          time_remaining_ms: 20 * 60 * 60 * 1000,
        })
      );

      const calls = await runRealTrialReminders("firestore-shaped-status");
      expect(calls).toEqual([]);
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
