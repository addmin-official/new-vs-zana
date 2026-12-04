/**
 * ZANA Client-Side Teacher Partnership & Referral API Service
 */

import { getFirebaseAuth } from "./firebase.ts";

async function getAuthHeaders(extra: Record<string, string> = {}): Promise<Headers> {
  const headers = new Headers(extra);
  if (!headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const auth = getFirebaseAuth();
  const user = auth?.currentUser;
  if (user) {
    const token = await user.getIdToken();
    headers.set("Authorization", `Bearer ${token}`);
  }
  return headers;
}

export interface PartnerProfile {
  id: string;
  user_id: string;
  display_name: string;
  phone?: string | null;
  school_name?: string | null;
  subject_specialty?: string | null;
  referral_code: string;
  referral_link: string;
  status: "pending" | "approved" | "rejected" | "suspended";
  total_students: number;
  active_students: number;
  total_commission: number;
  available_balance: number;
  reserved_balance: number;
  pending_balance: number;
  paid_balance: number;
  rejection_reason?: string | null;
  created_at: number;
  approved_at?: number | null;
}

export interface ReferredStudentRow {
  studentId: string;
  displayName: string;
  maskedPhone: string;
  registeredAt: number;
  planType: string | null;
  subscriptionStatus: string;
  teacherCommission: number;
  commissionStatus?: "pending" | "payable" | "paid" | "reversed" | "none";
}

export interface TeacherReferralPerformance {
  totalStudents: number;
  activeStudents: number;
  pendingSubscriptions: number;
  monthlyCount: number;
  annualCount: number;
  totalEarnedCommission: number;
}

export interface CommissionLedgerEntry {
  id: string;
  teacher_id: string;
  student_id: string;
  payment_id: string;
  plan_type: "monthly" | "annual";
  gross_amount: number;
  teacher_commission: number;
  platform_revenue: number;
  status: "pending" | "payable" | "paid" | "reversed";
  payout_id?: string | null;
  reversal_reason?: string | null;
  available_at: number;
  created_at: number;
  teacher_name?: string;
  referral_code?: string;
}

export interface TeacherPayoutEntry {
  id: string;
  teacher_id: string;
  amount: number;
  status: "requested" | "approved" | "paid" | "rejected";
  accounting_month: string;
  transaction_reference?: string | null;
  notes?: string | null;
  requested_at: number;
  processed_at?: number | null;
  paid_at?: number | null;
  teacher_name?: string;
  referral_code?: string;
}

export interface PartnershipAuditEntry {
  id: string;
  event_type: string;
  actor_id?: string | null;
  actor_role: "teacher" | "admin" | "system";
  teacher_id?: string | null;
  payout_id?: string | null;
  commission_id?: string | null;
  previous_status?: string | null;
  new_status?: string | null;
  metadata_json?: string | null;
  created_at: number;
}

export interface ScheduledJobRunEntry {
  id: string;
  job_name: string;
  status: "running" | "completed" | "partial_failure" | "failed";
  processed_count: number;
  released_count: number;
  error_count: number;
  error_summary?: string | null;
  started_at: number;
  completed_at?: number | null;
}

export interface AdminPartnershipSummary {
  totalPending: number;
  totalPayable: number;
  totalReserved: number;
  totalPaid: number;
  outstandingRequestsCount: number;
  approvedAwaitingExecutionCount: number;
  rejectedPayoutsCount: number;
}

export interface PartnerDashboardResponse {
  ok: boolean;
  registered: boolean;
  partner?: PartnerProfile;
  students?: ReferredStudentRow[];
  recentCommissions?: CommissionLedgerEntry[];
  payouts?: TeacherPayoutEntry[];
  performance?: TeacherReferralPerformance;
  recentActivity?: PartnershipAuditEntry[];
  minPayoutThreshold?: number;
  eligibleForPayout?: boolean;
}

export async function validateReferralCodeApi(code: string): Promise<{
  ok: boolean;
  valid: boolean;
  referralCode?: string;
  teacherDisplayName?: string;
  reason?: string;
}> {
  const res = await fetch(`/api/referrals/validate?code=${encodeURIComponent(code.trim())}`);
  const data = await res.json().catch(() => ({ ok: false, valid: false }));
  return data;
}

export async function attributeStudentApi(
  referralCode: string,
  source: "link" | "manual" | "registration" = "manual"
): Promise<{ ok: boolean; teacherDisplayName?: string; referralCode?: string; detail?: string; error?: string }> {
  const headers = await getAuthHeaders();
  const res = await fetch("/api/referrals/attribute", {
    method: "POST",
    headers,
    body: JSON.stringify({ referralCode, source }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || data.error || "نەتوانرا کۆدی بانگهێشت تۆمار بکرێت.");
  }
  return data;
}

export async function getMyAttributionApi(): Promise<{
  ok: boolean;
  attributed: boolean;
  teacherDisplayName?: string;
  referralCode?: string;
  attributedAt?: number;
}> {
  const headers = await getAuthHeaders();
  const res = await fetch("/api/referrals/my-attribution", { headers });
  if (!res.ok) return { ok: false, attributed: false };
  return res.json();
}

export async function registerTeacherPartnerApi(payload: {
  displayName: string;
  phone?: string;
  schoolName?: string;
  subjectSpecialty?: string;
}): Promise<{ ok: boolean; partner: PartnerProfile }> {
  const headers = await getAuthHeaders();
  const res = await fetch("/api/partners/register", {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || data.error || "تۆمارکردنی هاوبەشی سەرکەوتوو نەبوو.");
  }
  return data;
}

export async function getMyPartnerDashboardApi(): Promise<PartnerDashboardResponse> {
  const headers = await getAuthHeaders();
  const res = await fetch("/api/partners/me", { headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || data.error || "بارکردنی داتای هاوبەش سەرکەوتوو نەبوو.");
  }
  return data;
}

export async function requestTeacherPayoutApi(amount?: number, notes?: string): Promise<{ ok: boolean; payout: TeacherPayoutEntry }> {
  const headers = await getAuthHeaders();
  const res = await fetch("/api/partners/payouts/request", {
    method: "POST",
    headers,
    body: JSON.stringify({ amount, notes }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || data.error || "داواکاری پارەدان سەرکەوتوو نەبوو.");
  }
  return data;
}

export async function getAdminPartnershipOverviewApi(): Promise<{
  ok: boolean;
  partners: PartnerProfile[];
  ledger: CommissionLedgerEntry[];
  payouts: TeacherPayoutEntry[];
  summary?: AdminPartnershipSummary;
  scheduledStatus?: {
    lastRun: ScheduledJobRunEntry | null;
    lastSuccessfulRun: ScheduledJobRunEntry | null;
  };
  auditLogs?: PartnershipAuditEntry[];
}> {
  const headers = await getAuthHeaders();
  const res = await fetch("/api/admin/partners/overview", { headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || data.error || "هەڵە لە بارکردنی داتای هاوبەشان.");
  }
  return data;
}

export async function getAdminPayoutCommissionsApi(payoutId: string): Promise<{
  ok: boolean;
  commissions: CommissionLedgerEntry[];
}> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/admin/payouts/commissions?payoutId=${encodeURIComponent(payoutId)}`, { headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || data.error || "هەڵە لە بارکردنی کۆمیشنەکان.");
  }
  return data;
}

export async function adminManagePartnerApi(
  teacherId: string,
  action: "approve" | "reject" | "suspend" | "reactivate",
  reason?: string
): Promise<{ ok: boolean; partner: PartnerProfile }> {
  const headers = await getAuthHeaders();
  const res = await fetch("/api/admin/partners/action", {
    method: "POST",
    headers,
    body: JSON.stringify({ teacherId, action, reason }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || data.error || "هەڵە لە جێبەجێکردنی بڕیار.");
  }
  return data;
}

export async function adminReverseCommissionApi(
  paymentId: string,
  reason?: string
): Promise<{ ok: boolean; ledgerEntry: CommissionLedgerEntry }> {
  const headers = await getAuthHeaders();
  const res = await fetch("/api/admin/commissions/reverse", {
    method: "POST",
    headers,
    body: JSON.stringify({ paymentId, reason }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || data.error || "هەڵە لە پێچەوانەکردنەوەی کۆمیشن.");
  }
  return data;
}

export async function adminProcessPayoutApi(
  payoutId: string,
  action: "approve" | "paid" | "reject",
  transactionReference?: string,
  notes?: string
): Promise<{ ok: boolean; payout: TeacherPayoutEntry }> {
  const headers = await getAuthHeaders();
  const res = await fetch("/api/admin/payouts/action", {
    method: "POST",
    headers,
    body: JSON.stringify({ payoutId, action, transactionReference, notes }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || data.error || "هەڵە لە پرۆسێسکردنی پارەدان.");
  }
  return data;
}
