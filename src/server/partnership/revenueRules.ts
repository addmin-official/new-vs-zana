/**
 * ZANA Teacher Partnership & Revenue Sharing Rules
 * Centralized integer-IQD financial calculations. Floating-point arithmetic is strictly forbidden.
 */

export type CommissionPlanType = "monthly" | "annual";
export type InputPlanId = "monthly" | "yearly" | "annual";

export interface PlanRevenueSplit {
  planType: CommissionPlanType;
  grossAmount: number;
  platformRevenue: number;
  teacherCommission: number;
}

export const COMMISSION_HOLD_DAYS = 14;
export const COMMISSION_HOLD_MS = COMMISSION_HOLD_DAYS * 24 * 60 * 60 * 1000;
export const MIN_PAYOUT_IQD = 25000;

export const PLAN_REVENUE_SPLITS: Record<CommissionPlanType, PlanRevenueSplit> = {
  monthly: {
    planType: "monthly",
    grossAmount: 15000,
    platformRevenue: 10000,
    teacherCommission: 5000,
  },
  annual: {
    planType: "annual",
    grossAmount: 95000,
    platformRevenue: 65000,
    teacherCommission: 30000,
  },
};

/**
 * Maps ZANA subscription plan IDs ('monthly', 'yearly', 'annual') to exact integer IQD splits.
 * Throws if an unsupported plan ID is provided.
 */
export function calculateCommissionForPlan(planInput: string): PlanRevenueSplit {
  const normalized = (planInput || "").trim().toLowerCase();
  if (normalized === "monthly") {
    return { ...PLAN_REVENUE_SPLITS.monthly };
  }
  if (normalized === "yearly" || normalized === "annual") {
    return { ...PLAN_REVENUE_SPLITS.annual };
  }
  throw new Error(`Unsupported plan type for commission calculation: ${planInput}`);
}

/**
 * Computes the timestamp (ms) when a commission becomes payable after the 14-day hold.
 */
export function computeCommissionAvailableAt(verifiedAtMs: number): number {
  if (!Number.isFinite(verifiedAtMs) || verifiedAtMs <= 0) {
    throw new Error("Invalid payment verification timestamp");
  }
  return Math.trunc(verifiedAtMs) + COMMISSION_HOLD_MS;
}

/**
 * Formats an integer IQD amount for display/logs.
 */
export function formatIqd(amount: number): string {
  const safe = Math.trunc(Number.isFinite(amount) ? amount : 0);
  return `${safe.toLocaleString("en-US")} IQD`;
}

/**
 * Masks a student's phone number for teacher-facing interfaces.
 * Full phone numbers must never be exposed to teachers by default.
 * Examples:
 *  - "+9647501234567" -> "+964 750 *** 4567"
 *  - "07501234567"    -> "0750 *** 4567"
 *  - "" / null        -> "نادیار"
 */
export function maskPhoneNumber(phone: string | null | undefined): string {
  if (!phone) return "نادیار";
  const trimmed = phone.trim();
  if (!trimmed) return "نادیار";

  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 7) {
    return "***" + digits.slice(-2);
  }

  if (digits.startsWith("964") && digits.length >= 12) {
    const operator = digits.slice(3, 6);
    const last4 = digits.slice(-4);
    return `+964 ${operator} *** ${last4}`;
  }

  if (digits.startsWith("07") && digits.length === 11) {
    const prefix = digits.slice(0, 4);
    const last4 = digits.slice(-4);
    return `${prefix} *** ${last4}`;
  }

  const prefix = digits.slice(0, 3);
  const last4 = digits.slice(-4);
  return `${prefix} *** ${last4}`;
}

/**
 * Returns YYYY-MM accounting month in Baghdad timezone (UTC+3).
 */
export function getAccountingMonth(timestampMs: number): string {
  const baghdadOffsetMs = 3 * 60 * 60 * 1000;
  const d = new Date(timestampMs + baghdadOffsetMs);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}
