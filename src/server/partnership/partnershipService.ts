/**
 * ZANA Teacher Partnership & Revenue Sharing Service (PATCH 001 + PATCH 002)
 * Authoritative D1 database operations with strict server-side authorization,
 * atomic payout reservation, state machine enforcement, scheduled release, and audit trail.
 */

import type { D1DatabaseLike } from "../../core/brain/storage/AdminD1Repository.ts";
import {
  calculateCommissionForPlan,
  computeCommissionAvailableAt,
  getAccountingMonth,
  maskPhoneNumber,
  MIN_PAYOUT_IQD,
} from "./revenueRules.ts";
import {
  buildReferralLink,
  generateUniqueReferralCode,
  normalizeReferralCode,
} from "./referralCode.ts";

export type TeacherPartnerStatus = "pending" | "approved" | "rejected" | "suspended";
export type AttributionStatus = "active" | "inactive";
export type CommissionStatus = "pending" | "payable" | "paid" | "reversed";
export type PayoutStatus = "requested" | "approved" | "paid" | "rejected";
export type AuditActorRole = "teacher" | "admin" | "system";

export interface TeacherPartnerRecord {
  id: string;
  user_id: string;
  display_name: string;
  phone?: string | null;
  school_name?: string | null;
  subject_specialty?: string | null;
  referral_code: string;
  referral_link: string;
  status: TeacherPartnerStatus;
  total_students: number;
  active_students: number;
  total_commission: number;
  available_balance: number;
  reserved_balance: number;
  pending_balance: number;
  paid_balance: number;
  rejection_reason?: string | null;
  reviewed_by?: string | null;
  created_at: number;
  approved_at?: number | null;
  updated_at: number;
}

export interface StudentAttributionRecord {
  id: string;
  student_id: string;
  teacher_id: string;
  referral_code: string;
  attributed_at: number;
  attribution_status: AttributionStatus;
  source: "link" | "manual" | "registration";
  created_at: number;
}

export interface CommissionLedgerRecord {
  id: string;
  teacher_id: string;
  student_id: string;
  subscription_id: string;
  payment_id: string;
  plan_type: "monthly" | "annual";
  gross_amount: number;
  teacher_commission: number;
  platform_revenue: number;
  status: CommissionStatus;
  payout_id?: string | null;
  reversal_reason?: string | null;
  reversed_at?: number | null;
  available_at: number;
  created_at: number;
  updated_at: number;
}

export interface TeacherPayoutRecord {
  id: string;
  teacher_id: string;
  amount: number;
  status: PayoutStatus;
  accounting_month: string;
  admin_id?: string | null;
  admin_email?: string | null;
  transaction_reference?: string | null;
  notes?: string | null;
  requested_at: number;
  processed_at?: number | null;
  paid_at?: number | null;
  updated_at: number;
}

export interface PartnershipAuditRecord {
  id: string;
  event_type: string;
  actor_id?: string | null;
  actor_role: AuditActorRole;
  teacher_id?: string | null;
  payout_id?: string | null;
  commission_id?: string | null;
  previous_status?: string | null;
  new_status?: string | null;
  metadata_json?: string | null;
  created_at: number;
}

export interface ScheduledJobRunRecord {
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

export interface ReferredStudentSummary {
  studentId: string;
  displayName: string;
  maskedPhone: string;
  registeredAt: number;
  planType: string | null;
  subscriptionStatus: string;
  teacherCommission: number;
  commissionStatus: CommissionStatus | "none";
}

export interface TeacherReferralPerformance {
  totalStudents: number;
  activeStudents: number;
  pendingSubscriptions: number;
  monthlyCount: number;
  annualCount: number;
  totalEarnedCommission: number;
}

function generateId(prefix: string): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}_${Date.now()}_${hex}`;
}

/**
 * Writes an append-only audit log entry without sensitive student PII.
 */
export async function recordPartnershipAudit(
  db: D1DatabaseLike,
  input: {
    eventType: string;
    actorId?: string | null;
    actorRole: AuditActorRole;
    teacherId?: string | null;
    payoutId?: string | null;
    commissionId?: string | null;
    previousStatus?: string | null;
    newStatus?: string | null;
    metadata?: Record<string, unknown>;
    now?: number;
  }
): Promise<void> {
  const id = generateId("aud");
  const createdAt = input.now ?? Date.now();
  const metadataJson = input.metadata ? JSON.stringify(input.metadata) : null;

  await db
    .prepare(
      `INSERT INTO partnership_audit_log
       (id, event_type, actor_id, actor_role, teacher_id, payout_id, commission_id, previous_status, new_status, metadata_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      input.eventType,
      input.actorId ?? null,
      input.actorRole,
      input.teacherId ?? null,
      input.payoutId ?? null,
      input.commissionId ?? null,
      input.previousStatus ?? null,
      input.newStatus ?? null,
      metadataJson,
      createdAt
    )
    .run();
}

/**
 * Registers a new teacher partner application.
 * Status always starts as 'pending' and requires admin approval before referral activation.
 */
export async function registerTeacherPartner(
  db: D1DatabaseLike,
  input: {
    userId: string;
    displayName: string;
    phone?: string;
    schoolName?: string;
    subjectSpecialty?: string;
    origin?: string;
    now?: number;
  }
): Promise<{ ok: true; partner: TeacherPartnerRecord } | { ok: false; code: string; status: number; error: string }> {
  const userId = input.userId.trim();
  const displayName = input.displayName.trim().slice(0, 100);
  if (!userId || !displayName || displayName.length < 2) {
    return {
      ok: false,
      code: "INVALID_INPUT",
      status: 400,
      error: "ناوی تەواو پێویستە (بەلایەنی کەم ٢ پیت).",
    };
  }

  const existing = await db
    .prepare("SELECT * FROM teacher_partners WHERE user_id = ? LIMIT 1")
    .bind(userId)
    .first<TeacherPartnerRecord>();

  if (existing) {
    return {
      ok: false,
      code: "ALREADY_REGISTERED",
      status: 409,
      error: "تۆ پێشتر داواکاری هاوبەشی مامۆستات تۆمار کردووە.",
    };
  }

  const referralCode = await generateUniqueReferralCode(displayName, async (candidate) => {
    const found = await db
      .prepare("SELECT id FROM teacher_partners WHERE LOWER(TRIM(referral_code)) = LOWER(TRIM(?)) LIMIT 1")
      .bind(candidate)
      .first<{ id: string }>();
    return Boolean(found);
  });

  const referralLink = buildReferralLink(referralCode, input.origin);
  const now = input.now ?? Date.now();
  const id = generateId("tp");

  await db
    .prepare(
      `INSERT INTO teacher_partners
       (id, user_id, display_name, phone, school_name, subject_specialty, referral_code, referral_link, status,
        total_students, active_students, total_commission, available_balance, reserved_balance, pending_balance, paid_balance,
        created_at, approved_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, 0, 0, 0, 0, 0, 0, ?, NULL, ?)`
    )
    .bind(
      id,
      userId,
      displayName,
      input.phone ? input.phone.trim().slice(0, 30) : null,
      input.schoolName ? input.schoolName.trim().slice(0, 120) : null,
      input.subjectSpecialty ? input.subjectSpecialty.trim().slice(0, 80) : null,
      referralCode,
      referralLink,
      now,
      now
    )
    .run();

  const created = await db
    .prepare("SELECT * FROM teacher_partners WHERE id = ?")
    .bind(id)
    .first<TeacherPartnerRecord>();

  if (!created) {
    throw new Error("Failed to load created teacher partner");
  }

  return { ok: true, partner: created };
}

/**
 * Admin action to approve, reject, suspend, or reactivate a teacher partner.
 * Prevents self-approval and logs an audit entry.
 */
export async function adminManageTeacherPartner(
  db: D1DatabaseLike,
  input: {
    teacherId: string;
    action: "approve" | "reject" | "suspend" | "reactivate";
    adminUid?: string;
    adminEmail: string;
    reason?: string;
    now?: number;
  }
): Promise<{ ok: true; partner: TeacherPartnerRecord } | { ok: false; code: string; status: number; error: string }> {
  const partner = await db
    .prepare("SELECT * FROM teacher_partners WHERE id = ? LIMIT 1")
    .bind(input.teacherId)
    .first<TeacherPartnerRecord>();

  if (!partner) {
    return { ok: false, code: "NOT_FOUND", status: 404, error: "مامۆستای هاوبەش نەدۆزرایەوە." };
  }

  if (input.adminUid && partner.user_id === input.adminUid) {
    return {
      ok: false,
      code: "FORBIDDEN_SELF_APPROVAL",
      status: 403,
      error: "ئادمین ناتوانێت داواکاری خۆی پەسەند بکات.",
    };
  }

  const now = input.now ?? Date.now();
  const previousStatus = partner.status;
  let nextStatus: TeacherPartnerStatus;
  let approvedAt = partner.approved_at ?? null;
  let rejectionReason = partner.rejection_reason ?? null;

  if (input.action === "approve" || input.action === "reactivate") {
    nextStatus = "approved";
    approvedAt = approvedAt ?? now;
    rejectionReason = null;
  } else if (input.action === "reject") {
    nextStatus = "rejected";
    rejectionReason = (input.reason || "داواکارییەکە پەسەند نەکرا.").trim().slice(0, 400);
  } else if (input.action === "suspend") {
    nextStatus = "suspended";
    rejectionReason = (input.reason || "هەژماری هاوبەش ڕاگیرا.").trim().slice(0, 400);
  } else {
    return { ok: false, code: "INVALID_ACTION", status: 400, error: "کردارەکە نادروستە." };
  }

  await db
    .prepare(
      `UPDATE teacher_partners
       SET status = ?, approved_at = ?, rejection_reason = ?, reviewed_by = ?, updated_at = ?
       WHERE id = ?`
    )
    .bind(nextStatus, approvedAt, rejectionReason, input.adminEmail, now, partner.id)
    .run();

  await recordPartnershipAudit(db, {
    eventType: "partner_status_changed",
    actorId: input.adminUid || input.adminEmail,
    actorRole: "admin",
    teacherId: partner.id,
    previousStatus,
    newStatus: nextStatus,
    metadata: { action: input.action, reason: rejectionReason },
    now,
  });

  const updated = await db
    .prepare("SELECT * FROM teacher_partners WHERE id = ?")
    .bind(partner.id)
    .first<TeacherPartnerRecord>();

  return { ok: true, partner: updated! };
}

/**
 * Validates a referral code publicly (case-insensitive).
 * Only approved & active teachers return valid=true.
 */
export async function validateReferralCode(
  db: D1DatabaseLike,
  rawCode: string
): Promise<{
  valid: boolean;
  referralCode?: string;
  teacherDisplayName?: string;
  reason?: string;
}> {
  const normalized = normalizeReferralCode(rawCode);
  if (!normalized) {
    return { valid: false, reason: "INVALID_FORMAT" };
  }

  const partner = await db
    .prepare(
      "SELECT display_name, referral_code, status FROM teacher_partners WHERE LOWER(TRIM(referral_code)) = LOWER(TRIM(?)) LIMIT 1"
    )
    .bind(normalized)
    .first<{ display_name: string; referral_code: string; status: TeacherPartnerStatus }>();

  if (!partner) {
    return { valid: false, reason: "NOT_FOUND" };
  }

  if (partner.status !== "approved") {
    return { valid: false, reason: "PARTNER_INACTIVE" };
  }

  return {
    valid: true,
    referralCode: partner.referral_code,
    teacherDisplayName: partner.display_name,
  };
}

/**
 * Attributes a student to an approved teacher partner.
 */
export async function attributeStudentToTeacher(
  db: D1DatabaseLike,
  input: {
    studentId: string;
    referralCode: string;
    source?: "link" | "manual" | "registration";
    now?: number;
  }
): Promise<
  | { ok: true; attribution: StudentAttributionRecord; teacherDisplayName: string }
  | { ok: false; code: string; status: number; error: string }
> {
  const studentId = input.studentId.trim();
  const normalizedCode = normalizeReferralCode(input.referralCode);
  if (!studentId || !normalizedCode) {
    return {
      ok: false,
      code: "INVALID_REFERRAL_CODE",
      status: 400,
      error: "کۆدی بانگهێشتکردن نادروستە.",
    };
  }

  const existingAttribution = await db
    .prepare("SELECT * FROM student_attributions WHERE student_id = ? LIMIT 1")
    .bind(studentId)
    .first<StudentAttributionRecord>();

  if (existingAttribution) {
    return {
      ok: false,
      code: "ATTRIBUTION_ALREADY_EXISTS",
      status: 409,
      error: "ئەم قوتابییە پێشتر بە مامۆستایەکی ترەوە بەستراوەتەوە و ناگۆڕدرێت.",
    };
  }

  const paidReceipt = await db
    .prepare("SELECT id FROM payment_receipts WHERE user_id = ? AND status = 'approved' LIMIT 1")
    .bind(studentId)
    .first<{ id: string }>();

  if (paidReceipt) {
    return {
      ok: false,
      code: "PAYMENT_ALREADY_COMPLETED",
      status: 409,
      error: "ناتوانرێت کۆدی بانگهێشت دوای یەکەم پارەدانی سەرکەوتوو زیاد بکرێت.",
    };
  }

  const teacher = await db
    .prepare("SELECT * FROM teacher_partners WHERE LOWER(TRIM(referral_code)) = LOWER(TRIM(?)) LIMIT 1")
    .bind(normalizedCode)
    .first<TeacherPartnerRecord>();

  if (!teacher) {
    return {
      ok: false,
      code: "REFERRAL_CODE_NOT_FOUND",
      status: 404,
      error: "کۆدی بانگهێشتکردن نەدۆزرایەوە.",
    };
  }

  if (teacher.status !== "approved") {
    return {
      ok: false,
      code: "TEACHER_NOT_APPROVED",
      status: 403,
      error: "ئەم مامۆستایە هێشتا چالاک نەکراوە بۆ وەرگرتنی قوتابی.",
    };
  }

  if (teacher.user_id === studentId) {
    return {
      ok: false,
      code: "SELF_REFERRAL_FORBIDDEN",
      status: 403,
      error: "ناتوانیت کۆدی بانگهێشتی تایبەتی خۆت بۆ هەژماری خۆت بەکاربهێنیت.",
    };
  }

  const now = input.now ?? Date.now();
  const attributionId = generateId("attr");
  const source = input.source ?? "link";

  try {
    await db
      .prepare(
        `INSERT INTO student_attributions
         (id, student_id, teacher_id, referral_code, attributed_at, attribution_status, source, created_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`
      )
      .bind(attributionId, studentId, teacher.id, teacher.referral_code, now, source, now)
      .run();
  } catch (err: unknown) {
    const msg = (err as Error)?.message || String(err);
    if (msg.includes("UNIQUE") || msg.includes("constraint")) {
      return {
        ok: false,
        code: "ATTRIBUTION_ALREADY_EXISTS",
        status: 409,
        error: "ئەم قوتابییە پێشتر بە مامۆستایەکی ترەوە بەستراوەتەوە.",
      };
    }
    throw err;
  }

  await db
    .prepare(
      `UPDATE teacher_partners
       SET total_students = (SELECT COUNT(*) FROM student_attributions WHERE teacher_id = ? AND attribution_status = 'active'),
           updated_at = ?
       WHERE id = ?`
    )
    .bind(teacher.id, now, teacher.id)
    .run();

  const created = await db
    .prepare("SELECT * FROM student_attributions WHERE id = ?")
    .bind(attributionId)
    .first<StudentAttributionRecord>();

  return {
    ok: true,
    attribution: created!,
    teacherDisplayName: teacher.display_name,
  };
}

/**
 * Returns the student's referring teacher (public display info only).
 */
export async function getStudentAttributionInfo(
  db: D1DatabaseLike,
  studentId: string
): Promise<{
  attributed: boolean;
  teacherDisplayName?: string;
  referralCode?: string;
  attributedAt?: number;
  attributionStatus?: AttributionStatus;
}> {
  const row = await db
    .prepare(
      `SELECT sa.referral_code, sa.attributed_at, sa.attribution_status, tp.display_name
       FROM student_attributions sa
       JOIN teacher_partners tp ON tp.id = sa.teacher_id
       WHERE sa.student_id = ?
       LIMIT 1`
    )
    .bind(studentId)
    .first<{
      referral_code: string;
      attributed_at: number;
      attribution_status: AttributionStatus;
      display_name: string;
    }>();

  if (!row) {
    return { attributed: false };
  }

  return {
    attributed: true,
    teacherDisplayName: row.display_name,
    referralCode: row.referral_code,
    attributedAt: row.attributed_at,
    attributionStatus: row.attribution_status,
  };
}

/**
 * Recalculates and syncs a teacher's balances & active_students from commission_ledger.
 * - pending_balance: status = 'pending'
 * - available_balance: status = 'payable' AND payout_id IS NULL
 * - reserved_balance: status = 'payable' AND payout_id IS NOT NULL
 * - paid_balance: status = 'paid'
 */
export async function syncTeacherBalances(
  db: D1DatabaseLike,
  teacherId: string,
  now: number
): Promise<void> {
  const totals = await db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN status IN ('pending', 'payable', 'paid') THEN teacher_commission ELSE 0 END), 0) AS total_commission,
         COALESCE(SUM(CASE WHEN status = 'pending' THEN teacher_commission ELSE 0 END), 0) AS pending_balance,
         COALESCE(SUM(CASE WHEN status = 'payable' AND payout_id IS NULL THEN teacher_commission ELSE 0 END), 0) AS available_balance,
         COALESCE(SUM(CASE WHEN status = 'payable' AND payout_id IS NOT NULL THEN teacher_commission ELSE 0 END), 0) AS reserved_balance,
         COALESCE(SUM(CASE WHEN status = 'paid' THEN teacher_commission ELSE 0 END), 0) AS paid_balance,
         COUNT(DISTINCT CASE WHEN status IN ('pending', 'payable', 'paid') THEN student_id END) AS active_students
       FROM commission_ledger
       WHERE teacher_id = ?`
    )
    .bind(teacherId)
    .first<{
      total_commission: number;
      pending_balance: number;
      available_balance: number;
      reserved_balance: number;
      paid_balance: number;
      active_students: number;
    }>();

  await db
    .prepare(
      `UPDATE teacher_partners
       SET total_commission = ?,
           pending_balance = ?,
           available_balance = ?,
           reserved_balance = ?,
           paid_balance = ?,
           active_students = ?,
           total_students = (SELECT COUNT(*) FROM student_attributions WHERE teacher_id = ? AND attribution_status = 'active'),
           updated_at = ?
       WHERE id = ?`
    )
    .bind(
      Number(totals?.total_commission ?? 0),
      Number(totals?.pending_balance ?? 0),
      Number(totals?.available_balance ?? 0),
      Number(totals?.reserved_balance ?? 0),
      Number(totals?.paid_balance ?? 0),
      Number(totals?.active_students ?? 0),
      teacherId,
      now,
      teacherId
    )
    .run();
}

/**
 * Transitions eligible commissions from 'pending' to 'payable' once the 14-day hold expires.
 * Idempotent and bounded; writes audit records for each released commission.
 */
export async function releaseMatureCommissions(
  db: D1DatabaseLike,
  now: number,
  teacherId?: string,
  batchSize = 100
): Promise<number> {
  const safeLimit = Math.min(Math.max(Math.trunc(batchSize), 1), 500);
  const eligibleRes = teacherId
    ? await db
        .prepare(
          `SELECT id, teacher_id, teacher_commission
           FROM commission_ledger
           WHERE teacher_id = ? AND status = 'pending' AND available_at <= ?
           ORDER BY available_at ASC, created_at ASC
           LIMIT ?`
        )
        .bind(teacherId, now, safeLimit)
        .all<{ id: string; teacher_id: string; teacher_commission: number }>()
    : await db
        .prepare(
          `SELECT id, teacher_id, teacher_commission
           FROM commission_ledger
           WHERE status = 'pending' AND available_at <= ?
           ORDER BY available_at ASC, created_at ASC
           LIMIT ?`
        )
        .bind(now, safeLimit)
        .all<{ id: string; teacher_id: string; teacher_commission: number }>();

  const rows = eligibleRes.results || [];
  let releasedCount = 0;
  const affectedTeachers = new Set<string>();

  for (const row of rows) {
    const res = await db
      .prepare(
        `UPDATE commission_ledger
         SET status = 'payable', updated_at = ?
         WHERE id = ? AND status = 'pending' AND available_at <= ?`
      )
      .bind(now, row.id, now)
      .run();

    if (Number(res?.meta?.changes ?? 0) > 0) {
      releasedCount++;
      affectedTeachers.add(row.teacher_id);
      await recordPartnershipAudit(db, {
        eventType: "commission_released",
        actorId: "system:release",
        actorRole: "system",
        teacherId: row.teacher_id,
        commissionId: row.id,
        previousStatus: "pending",
        newStatus: "payable",
        metadata: { amountIqd: row.teacher_commission },
        now,
      });
    }
  }

  for (const tid of affectedTeachers) {
    await syncTeacherBalances(db, tid, now);
  }

  return releasedCount;
}

/**
 * Scheduled Cloudflare Worker cron runner for automatic commission release.
 * Processes bounded batches, isolates partial failures, and records run telemetry & audit logs.
 */
export async function runScheduledCommissionRelease(
  db: D1DatabaseLike,
  options: { now?: number; batchSize?: number } = {}
): Promise<{
  runId: string;
  status: "completed" | "partial_failure" | "failed";
  processedCount: number;
  releasedCount: number;
  errorCount: number;
  errorSummary?: string;
}> {
  const now = options.now ?? Date.now();
  const batchSize = Math.min(Math.max(Math.trunc(options.batchSize ?? 100), 1), 500);
  const runId = generateId("cron");

  await db
    .prepare(
      `INSERT INTO scheduled_job_runs
       (id, job_name, status, processed_count, released_count, error_count, started_at)
       VALUES (?, 'commission_release', 'running', 0, 0, 0, ?)`
    )
    .bind(runId, now)
    .run();

  let processedCount = 0;
  let releasedCount = 0;
  let errorCount = 0;
  const errors: string[] = [];
  const affectedTeachers = new Set<string>();

  try {
    const eligibleRes = await db
      .prepare(
        `SELECT id, teacher_id, teacher_commission
         FROM commission_ledger
         WHERE status = 'pending' AND available_at <= ?
         ORDER BY available_at ASC, created_at ASC
         LIMIT ?`
      )
      .bind(now, batchSize)
      .all<{ id: string; teacher_id: string; teacher_commission: number }>();

    const rows = eligibleRes.results || [];
    processedCount = rows.length;

    for (const row of rows) {
      try {
        const res = await db
          .prepare(
            `UPDATE commission_ledger
             SET status = 'payable', updated_at = ?
             WHERE id = ? AND status = 'pending' AND available_at <= ?`
          )
          .bind(now, row.id, now)
          .run();

        if (Number(res?.meta?.changes ?? 0) > 0) {
          releasedCount++;
          affectedTeachers.add(row.teacher_id);
          await recordPartnershipAudit(db, {
            eventType: "commission_released",
            actorId: "system:cron",
            actorRole: "system",
            teacherId: row.teacher_id,
            commissionId: row.id,
            previousStatus: "pending",
            newStatus: "payable",
            metadata: { runId, amountIqd: row.teacher_commission },
            now,
          });
        }
      } catch (itemErr: unknown) {
        errorCount++;
        errors.push(`commission:${row.id}:${(itemErr as Error)?.message || String(itemErr)}`);
      }
    }

    for (const tid of affectedTeachers) {
      try {
        await syncTeacherBalances(db, tid, now);
      } catch (syncErr: unknown) {
        errorCount++;
        errors.push(`sync:${tid}:${(syncErr as Error)?.message || String(syncErr)}`);
      }
    }

    const finalStatus: "completed" | "partial_failure" | "failed" =
      errorCount === 0 ? "completed" : releasedCount > 0 ? "partial_failure" : "failed";
    const errorSummary = errors.length > 0 ? errors.join("; ").slice(0, 500) : null;
    const completedAt = Date.now();

    await db
      .prepare(
        `UPDATE scheduled_job_runs
         SET status = ?, processed_count = ?, released_count = ?, error_count = ?, error_summary = ?, completed_at = ?
         WHERE id = ?`
      )
      .bind(finalStatus, processedCount, releasedCount, errorCount, errorSummary, completedAt, runId)
      .run();

    await recordPartnershipAudit(db, {
      eventType: errorCount > 0 ? "scheduled_release_failed" : "scheduled_release_run",
      actorId: "system:cron",
      actorRole: "system",
      previousStatus: "running",
      newStatus: finalStatus,
      metadata: { runId, processedCount, releasedCount, errorCount, errorSummary },
      now: completedAt,
    });

    return {
      runId,
      status: finalStatus,
      processedCount,
      releasedCount,
      errorCount,
      errorSummary: errorSummary ?? undefined,
    };
  } catch (fatalErr: unknown) {
    const errorSummary = ((fatalErr as Error)?.message || String(fatalErr)).slice(0, 500);
    const completedAt = Date.now();
    await db
      .prepare(
        `UPDATE scheduled_job_runs
         SET status = 'failed', processed_count = ?, released_count = ?, error_count = ?, error_summary = ?, completed_at = ?
         WHERE id = ?`
      )
      .bind(processedCount, releasedCount, errorCount + 1, errorSummary, completedAt, runId)
      .run();

    await recordPartnershipAudit(db, {
      eventType: "scheduled_release_failed",
      actorId: "system:cron",
      actorRole: "system",
      previousStatus: "running",
      newStatus: "failed",
      metadata: { runId, errorSummary },
      now: completedAt,
    }).catch(() => {});

    return {
      runId,
      status: "failed",
      processedCount,
      releasedCount,
      errorCount: errorCount + 1,
      errorSummary,
    };
  }
}

/**
 * Processes a verified payment and creates a 14-day held commission ledger entry if the student is attributed.
 * Idempotent by paymentId.
 */
export async function processVerifiedPaymentCommission(
  db: D1DatabaseLike,
  input: {
    paymentId: string;
    studentId: string;
    subscriptionId: string;
    planId: string;
    verifiedAt?: number;
  }
): Promise<{
  created: boolean;
  reason?: string;
  ledgerEntry?: CommissionLedgerRecord;
}> {
  const paymentId = input.paymentId.trim();
  const studentId = input.studentId.trim();
  const verifiedAt = input.verifiedAt ?? Date.now();

  if (!paymentId || !studentId) {
    return { created: false, reason: "invalid_input" };
  }

  const existingLedger = await db
    .prepare("SELECT * FROM commission_ledger WHERE payment_id = ? LIMIT 1")
    .bind(paymentId)
    .first<CommissionLedgerRecord>();

  if (existingLedger) {
    // Reconcile denormalized balances on retry in case the prior insert succeeded
    // but the subsequent balance synchronization failed.
    await syncTeacherBalances(db, existingLedger.teacher_id, verifiedAt);
    return { created: false, reason: "duplicate_payment_id", ledgerEntry: existingLedger };
  }

  const attribution = await db
    .prepare("SELECT * FROM student_attributions WHERE student_id = ? AND attribution_status = 'active' LIMIT 1")
    .bind(studentId)
    .first<StudentAttributionRecord>();

  if (!attribution) {
    return { created: false, reason: "no_active_attribution" };
  }

  const teacher = await db
    .prepare("SELECT * FROM teacher_partners WHERE id = ? LIMIT 1")
    .bind(attribution.teacher_id)
    .first<TeacherPartnerRecord>();

  if (!teacher || teacher.status !== "approved" || teacher.user_id === studentId) {
    return { created: false, reason: "teacher_ineligible" };
  }

  const split = calculateCommissionForPlan(input.planId);
  const availableAt = computeCommissionAvailableAt(verifiedAt);
  const ledgerId = generateId("comm");

  try {
    await db
      .prepare(
        `INSERT INTO commission_ledger
         (id, teacher_id, student_id, subscription_id, payment_id, plan_type,
          gross_amount, teacher_commission, platform_revenue, status, available_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`
      )
      .bind(
        ledgerId,
        teacher.id,
        studentId,
        input.subscriptionId || studentId,
        paymentId,
        split.planType,
        split.grossAmount,
        split.teacherCommission,
        split.platformRevenue,
        availableAt,
        verifiedAt,
        verifiedAt
      )
      .run();
  } catch (err: unknown) {
    const msg = (err as Error)?.message || String(err);
    if (msg.includes("UNIQUE") || msg.includes("constraint")) {
      const raceExisting = await db
        .prepare("SELECT * FROM commission_ledger WHERE payment_id = ? LIMIT 1")
        .bind(paymentId)
        .first<CommissionLedgerRecord>();
      if (raceExisting) await syncTeacherBalances(db, raceExisting.teacher_id, verifiedAt);
      return { created: false, reason: "duplicate_payment_id", ledgerEntry: raceExisting ?? undefined };
    }
    throw err;
  }

  await syncTeacherBalances(db, teacher.id, verifiedAt);

  const created = await db
    .prepare("SELECT * FROM commission_ledger WHERE id = ?")
    .bind(ledgerId)
    .first<CommissionLedgerRecord>();

  return { created: true, ledgerEntry: created! };
}

/**
 * Reverses a commission when the corresponding payment is refunded or charged back.
 * Handles:
 * 1. Pending / unreserved payable commission -> reversed directly.
 * 2. Reserved payable commission (linked to an unexecuted requested/approved payout) ->
 *    reverses commission, auto-rejects the unexecuted payout, and releases sibling reserved commissions back to payable.
 * 3. Paid commission -> blocked (409 ALREADY_PAID) and audited.
 */
export async function reverseCommissionForPayment(
  db: D1DatabaseLike,
  input: {
    paymentId: string;
    reason?: string;
    adminId?: string;
    now?: number;
  }
): Promise<{ ok: true; ledgerEntry: CommissionLedgerRecord } | { ok: false; code: string; status: number; error: string }> {
  const entry = await db
    .prepare("SELECT * FROM commission_ledger WHERE payment_id = ? LIMIT 1")
    .bind(input.paymentId.trim())
    .first<CommissionLedgerRecord>();

  if (!entry) {
    return { ok: false, code: "NOT_FOUND", status: 404, error: "تۆماری کۆمیشن بۆ ئەم پارەدانە نەدۆزرایەوە." };
  }

  if (entry.status === "reversed") {
    return { ok: false, code: "ALREADY_REVERSED", status: 409, error: "ئەم کۆمیشنە پێشتر پێچەوانە کراوەتەوە (Reversed)." };
  }

  const now = input.now ?? Date.now();
  const reason = (input.reason || "پارەدان گەڕێندرایەوە (Refund/Chargeback)").trim().slice(0, 400);

  if (entry.status === "paid") {
    await recordPartnershipAudit(db, {
      eventType: "commission_reversal_blocked",
      actorId: input.adminId || "admin",
      actorRole: "admin",
      teacherId: entry.teacher_id,
      payoutId: entry.payout_id,
      commissionId: entry.id,
      previousStatus: "paid",
      newStatus: "paid",
      metadata: { paymentId: entry.payment_id, reason },
      now,
    });
    return {
      ok: false,
      code: "ALREADY_PAID",
      status: 409,
      error: "ناتوانرێت کۆمیشنێکی پارەدراو (Paid) ڕاستەوخۆ پێچەوانە بکرێتەوە.",
    };
  }

  const linkedPayoutId = entry.payout_id;
  if (linkedPayoutId) {
    const linkedPayout = await db
      .prepare("SELECT * FROM teacher_payouts WHERE id = ? LIMIT 1")
      .bind(linkedPayoutId)
      .first<TeacherPayoutRecord>();

    if (linkedPayout && linkedPayout.status === "paid") {
      return {
        ok: false,
        code: "ALREADY_PAID",
        status: 409,
        error: "ئەم کۆمیشنە بەشێکە لە پارەدانێکی تەواوبوو.",
      };
    }

    if (linkedPayout && (linkedPayout.status === "requested" || linkedPayout.status === "approved")) {
      const prevPayoutStatus = linkedPayout.status;
      await db
        .prepare(
          `UPDATE teacher_payouts
           SET status = 'rejected', notes = ?, processed_at = ?, updated_at = ?
           WHERE id = ? AND status IN ('requested', 'approved')`
        )
        .bind("کۆمیشنێکی تەرخانکراو گەڕێندرایەوە (Refund)", now, now, linkedPayout.id)
        .run();

      // Release all other reserved commissions on this unexecuted payout back to unreserved payable
      await db
        .prepare(
          `UPDATE commission_ledger
           SET payout_id = NULL, updated_at = ?
           WHERE payout_id = ? AND id != ? AND status = 'payable'`
        )
        .bind(now, linkedPayout.id, entry.id)
        .run();

      await recordPartnershipAudit(db, {
        eventType: "payout_rejected",
        actorId: input.adminId || "system:refund",
        actorRole: "admin",
        teacherId: entry.teacher_id,
        payoutId: linkedPayout.id,
        commissionId: entry.id,
        previousStatus: prevPayoutStatus,
        newStatus: "rejected",
        metadata: { reason: "Reserved commission refunded", paymentId: entry.payment_id },
        now,
      });
    }
  }

  const prevStatus = entry.status;
  await db
    .prepare(
      `UPDATE commission_ledger
       SET status = 'reversed', payout_id = NULL, reversal_reason = ?, reversed_at = ?, updated_at = ?
       WHERE id = ? AND status IN ('pending', 'payable')`
    )
    .bind(reason, now, now, entry.id)
    .run();

  await recordPartnershipAudit(db, {
    eventType: "commission_reversed",
    actorId: input.adminId || "admin",
    actorRole: "admin",
    teacherId: entry.teacher_id,
    payoutId: linkedPayoutId,
    commissionId: entry.id,
    previousStatus: prevStatus,
    newStatus: "reversed",
    metadata: { paymentId: entry.payment_id, amountIqd: entry.teacher_commission, reason },
    now,
  });

  await syncTeacherBalances(db, entry.teacher_id, now);

  const updated = await db
    .prepare("SELECT * FROM commission_ledger WHERE id = ?")
    .bind(entry.id)
    .first<CommissionLedgerRecord>();

  return { ok: true, ledgerEntry: updated! };
}

/**
 * Fetches complete Teacher Partner Dashboard data for the authenticated teacher.
 */
export async function getTeacherDashboardData(
  db: D1DatabaseLike,
  userId: string,
  now = Date.now()
): Promise<{
  registered: boolean;
  partner?: TeacherPartnerRecord;
  students?: ReferredStudentSummary[];
  recentCommissions?: CommissionLedgerRecord[];
  payouts?: TeacherPayoutRecord[];
  performance?: TeacherReferralPerformance;
  recentActivity?: PartnershipAuditRecord[];
  minPayoutThreshold: number;
  eligibleForPayout: boolean;
}> {
  const partner = await db
    .prepare("SELECT * FROM teacher_partners WHERE user_id = ? LIMIT 1")
    .bind(userId)
    .first<TeacherPartnerRecord>();

  if (!partner) {
    return { registered: false, minPayoutThreshold: MIN_PAYOUT_IQD, eligibleForPayout: false };
  }

  await releaseMatureCommissions(db, now, partner.id);
  await syncTeacherBalances(db, partner.id, now);

  const freshPartner = await db
    .prepare("SELECT * FROM teacher_partners WHERE id = ?")
    .bind(partner.id)
    .first<TeacherPartnerRecord>();

  const studentRows = await db
    .prepare(
      `SELECT
         sa.student_id,
         sa.attributed_at,
         s.name AS student_name,
         s.phone AS student_phone,
         sub.plan_id AS sub_plan_id,
         sub.status AS sub_status,
         COALESCE(
           (SELECT SUM(cl.teacher_commission)
            FROM commission_ledger cl
            WHERE cl.teacher_id = sa.teacher_id
              AND cl.student_id = sa.student_id
              AND cl.status IN ('pending', 'payable', 'paid')),
           0
         ) AS earned_commission
       FROM student_attributions sa
       LEFT JOIN students s ON (s.firebase_uid = sa.student_id OR s.id = sa.student_id)
       LEFT JOIN subscriptions sub ON sub.user_id = sa.student_id
       WHERE sa.teacher_id = ?
       ORDER BY sa.attributed_at DESC
       LIMIT 200`
    )
    .bind(partner.id)
    .all<{
      student_id: string;
      attributed_at: number;
      student_name?: string | null;
      student_phone?: string | null;
      sub_plan_id?: string | null;
      sub_status?: string | null;
      earned_commission: number;
    }>();

  const commissionsRes = await db
    .prepare(
      `SELECT id, teacher_id, student_id, subscription_id, payment_id, plan_type,
              gross_amount, teacher_commission, platform_revenue, status, payout_id,
              reversal_reason, reversed_at, available_at, created_at, updated_at
       FROM commission_ledger
       WHERE teacher_id = ?
       ORDER BY created_at DESC
       LIMIT 50`
    )
    .bind(partner.id)
    .all<CommissionLedgerRecord>();

  const commissions = commissionsRes.results || [];
  const latestCommissionByStudent = new Map<string, CommissionStatus>();
  for (const c of commissions) {
    if (!latestCommissionByStudent.has(c.student_id)) {
      latestCommissionByStudent.set(c.student_id, c.status);
    }
  }

  const students: ReferredStudentSummary[] = (studentRows.results || []).map((r, idx) => ({
    studentId: `stu_${idx + 1}`,
    displayName: r.student_name?.trim() || "قوتابی زانا",
    maskedPhone: maskPhoneNumber(r.student_phone),
    registeredAt: Number(r.attributed_at),
    planType: r.sub_plan_id || null,
    subscriptionStatus: r.sub_status || "trial",
    teacherCommission: Number(r.earned_commission || 0),
    commissionStatus: latestCommissionByStudent.get(r.student_id) || "none",
  }));

  const payoutsRes = await db
    .prepare(
      `SELECT * FROM teacher_payouts
       WHERE teacher_id = ?
       ORDER BY requested_at DESC
       LIMIT 50`
    )
    .bind(partner.id)
    .all<TeacherPayoutRecord>();

  let recentActivity: PartnershipAuditRecord[] = [];
  try {
    const activityRes = await db
      .prepare(
        `SELECT id, event_type, actor_id, actor_role, teacher_id, payout_id, commission_id,
                previous_status, new_status, metadata_json, created_at
         FROM partnership_audit_log
         WHERE teacher_id = ?
         ORDER BY created_at DESC
         LIMIT 15`
      )
      .bind(partner.id)
      .all<PartnershipAuditRecord>();
    recentActivity = activityRes.results || [];
  } catch {
    recentActivity = [];
  }

  const performance: TeacherReferralPerformance = {
    totalStudents: Number(freshPartner?.total_students ?? 0),
    activeStudents: Number(freshPartner?.active_students ?? 0),
    pendingSubscriptions: students.filter((s) => s.subscriptionStatus !== "active").length,
    monthlyCount: commissions.filter((c) => c.plan_type === "monthly" && c.status !== "reversed").length,
    annualCount: commissions.filter((c) => c.plan_type === "annual" && c.status !== "reversed").length,
    totalEarnedCommission: Number(freshPartner?.total_commission ?? 0),
  };

  const available = Number(freshPartner?.available_balance ?? 0);

  return {
    registered: true,
    partner: freshPartner!,
    students,
    recentCommissions: commissions,
    payouts: payoutsRes.results || [],
    performance,
    recentActivity,
    minPayoutThreshold: MIN_PAYOUT_IQD,
    eligibleForPayout: freshPartner?.status === "approved" && available >= MIN_PAYOUT_IQD,
  };
}

/**
 * Selects whole unreserved payable commission entries summing exactly to targetAmount (FIFO).
 * Returns null if no exact subset exists (since ledger rows are atomic 5,000 / 30,000 IQD entries).
 */
function selectExactCommissionsForAmount(
  entries: Array<{ id: string; teacher_commission: number }>,
  targetAmount: number
): Array<{ id: string; teacher_commission: number }> | null {
  // Fast path: FIFO prefix exact match
  let fifoSum = 0;
  const fifoSelected: Array<{ id: string; teacher_commission: number }> = [];
  for (const e of entries) {
    if (fifoSum + e.teacher_commission <= targetAmount) {
      fifoSelected.push(e);
      fifoSum += e.teacher_commission;
      if (fifoSum === targetAmount) return fifoSelected;
    }
  }

  // Exact subset match for mixed 5,000 / 30,000 entries
  const dp = new Map<number, number[]>();
  dp.set(0, []);
  for (let i = 0; i < entries.length; i++) {
    const amt = entries[i].teacher_commission;
    if (amt <= 0 || amt > targetAmount) continue;
    const currentEntries = Array.from(dp.entries());
    for (const [sum, idxs] of currentEntries) {
      const nextSum = sum + amt;
      if (nextSum <= targetAmount && !dp.has(nextSum)) {
        dp.set(nextSum, [...idxs, i]);
      }
    }
    if (dp.has(targetAmount)) {
      return dp.get(targetAmount)!.map((idx) => entries[idx]);
    }
  }
  return null;
}

/**
 * Creates a payout request for an approved teacher and atomically reserves eligible payable commissions.
 * Prevents concurrent double-spending via conditional `WHERE status = 'payable' AND payout_id IS NULL`.
 */
export async function requestTeacherPayout(
  db: D1DatabaseLike,
  input: {
    userId: string;
    amount?: number;
    notes?: string;
    now?: number;
  }
): Promise<{ ok: true; payout: TeacherPayoutRecord } | { ok: false; code: string; status: number; error: string }> {
  const now = input.now ?? Date.now();
  const partner = await db
    .prepare("SELECT * FROM teacher_partners WHERE user_id = ? LIMIT 1")
    .bind(input.userId)
    .first<TeacherPartnerRecord>();

  if (!partner) {
    return { ok: false, code: "NOT_FOUND", status: 404, error: "هەژماری مامۆستای هاوبەش نەدۆزرایەوە." };
  }

  if (partner.status !== "approved") {
    return { ok: false, code: "PARTNER_NOT_APPROVED", status: 403, error: "هەژماری هاوبەش چالاک نییە." };
  }

  await releaseMatureCommissions(db, now, partner.id);
  await syncTeacherBalances(db, partner.id, now);

  const refreshed = await db
    .prepare("SELECT * FROM teacher_partners WHERE id = ?")
    .bind(partner.id)
    .first<TeacherPartnerRecord>();

  const available = Number(refreshed?.available_balance ?? 0);
  const requestedAmount = input.amount !== undefined ? Math.trunc(input.amount) : available;

  if (!Number.isInteger(requestedAmount) || requestedAmount < MIN_PAYOUT_IQD) {
    return {
      ok: false,
      code: "BELOW_MINIMUM_PAYOUT",
      status: 400,
      error: `کەمترین بڕ بۆ ڕاکێشانی پارە ${MIN_PAYOUT_IQD.toLocaleString("en-US")} دیناری عێراقییە.`,
    };
  }

  if (requestedAmount > available) {
    return {
      ok: false,
      code: "INSUFFICIENT_PAYABLE_BALANCE",
      status: 400,
      error: "باڵانسی ئامادەکراو (Payable) بەشی ئەم بڕە ناکات.",
    };
  }

  const unreservedRes = await db
    .prepare(
      `SELECT id, teacher_commission
       FROM commission_ledger
       WHERE teacher_id = ? AND status = 'payable' AND payout_id IS NULL
       ORDER BY created_at ASC`
    )
    .bind(partner.id)
    .all<{ id: string; teacher_commission: number }>();

  const unreservedEntries = unreservedRes.results || [];
  const selected = selectExactCommissionsForAmount(unreservedEntries, requestedAmount);

  if (!selected || selected.length === 0) {
    return {
      ok: false,
      code: "UNSPLITTABLE_COMMISSION_AMOUNT",
      status: 400,
      error: "بڕی داواکراو لەگەڵ تۆمارە بەردەستەکانی کۆمیشن یەکناگرێتەوە. تکایە تەواوی باڵانسی ئامادەکراو داوا بکە.",
    };
  }

  const payoutId = generateId("pay");
  const accountingMonth = getAccountingMonth(now);

  await db
    .prepare(
      `INSERT INTO teacher_payouts
       (id, teacher_id, amount, status, accounting_month, notes, requested_at, updated_at)
       VALUES (?, ?, ?, 'requested', ?, ?, ?, ?)`
    )
    .bind(
      payoutId,
      partner.id,
      requestedAmount,
      accountingMonth,
      input.notes ? input.notes.trim().slice(0, 300) : null,
      now,
      now
    )
    .run();

  // Atomically reserve each selected commission entry conditionally
  const reservedIds: string[] = [];
  for (const entry of selected) {
    const reserveRes = await db
      .prepare(
        `UPDATE commission_ledger
         SET payout_id = ?, updated_at = ?
         WHERE id = ? AND status = 'payable' AND payout_id IS NULL`
      )
      .bind(payoutId, now, entry.id)
      .run();

    if (Number(reserveRes?.meta?.changes ?? 0) === 0) {
      // Concurrent reservation conflict: roll back any rows we reserved and reject this payout
      for (const rid of reservedIds) {
        await db
          .prepare("UPDATE commission_ledger SET payout_id = NULL, updated_at = ? WHERE id = ? AND payout_id = ?")
          .bind(now, rid, payoutId)
          .run();
      }
      await db
        .prepare("UPDATE teacher_payouts SET status = 'rejected', notes = 'Concurrent reservation conflict', updated_at = ? WHERE id = ?")
        .bind(now, payoutId)
        .run();

      return {
        ok: false,
        code: "CONCURRENT_PAYOUT_CONFLICT",
        status: 409,
        error: "داواکارییەکی هاوکات هەمان کۆمیشنی تەرخان کردووە. تکایە دووبارە هەوڵبدەوە.",
      };
    }
    reservedIds.push(entry.id);
  }

  await recordPartnershipAudit(db, {
    eventType: "payout_requested",
    actorId: input.userId,
    actorRole: "teacher",
    teacherId: partner.id,
    payoutId,
    previousStatus: null,
    newStatus: "requested",
    metadata: { amountIqd: requestedAmount, reservedCommissions: reservedIds.length, accountingMonth },
    now,
  });

  await syncTeacherBalances(db, partner.id, now);

  const created = await db
    .prepare("SELECT * FROM teacher_payouts WHERE id = ?")
    .bind(payoutId)
    .first<TeacherPayoutRecord>();

  return { ok: true, payout: created! };
}

/**
 * Admin workflow enforcing the strict payout state machine:
 * - requested -> approved
 * - requested -> rejected (releases reserved commissions)
 * - approved -> paid (requires transactionReference, marks reserved commissions paid)
 * - approved -> rejected (only when paid_at IS NULL, releases reserved commissions, requires audit reason)
 * - paid -> * is strictly forbidden (409 PAID_PAYOUT_IMMUTABLE)
 */
export async function adminProcessPayout(
  db: D1DatabaseLike,
  input: {
    payoutId: string;
    action: "approve" | "paid" | "reject";
    adminId: string;
    adminEmail: string;
    transactionReference?: string;
    notes?: string;
    now?: number;
  }
): Promise<{ ok: true; payout: TeacherPayoutRecord } | { ok: false; code: string; status: number; error: string }> {
  const now = input.now ?? Date.now();
  const payout = await db
    .prepare("SELECT * FROM teacher_payouts WHERE id = ? LIMIT 1")
    .bind(input.payoutId)
    .first<TeacherPayoutRecord>();

  if (!payout) {
    return { ok: false, code: "NOT_FOUND", status: 404, error: "داواکاری پارەدان نەدۆزرایەوە." };
  }

  if (payout.status === "paid") {
    return {
      ok: false,
      code: "PAID_PAYOUT_IMMUTABLE",
      status: 409,
      error: "پارەدانێکی تەواوبوو (Paid) ناگۆڕدرێت و پێچەوانە ناکرێتەوە.",
    };
  }

  if (payout.status === "rejected") {
    return {
      ok: false,
      code: "INVALID_STATE_TRANSITION",
      status: 409,
      error: "ئەم داواکارییە پێشتر ڕەتکراوەتەوە.",
    };
  }

  if (input.action === "approve") {
    if (payout.status !== "requested") {
      return {
        ok: false,
        code: "INVALID_STATE_TRANSITION",
        status: 409,
        error: "تەنها داواکاری چاوەڕوانکراو (requested) پەسەند دەکرێت.",
      };
    }

    const res = await db
      .prepare(
        `UPDATE teacher_payouts
         SET status = 'approved', admin_id = ?, admin_email = ?, processed_at = ?, notes = COALESCE(?, notes), updated_at = ?
         WHERE id = ? AND status = 'requested'`
      )
      .bind(input.adminId, input.adminEmail, now, input.notes?.trim() || null, now, payout.id)
      .run();

    if (Number(res?.meta?.changes ?? 0) === 0) {
      return { ok: false, code: "CONCURRENT_ACTION_CONFLICT", status: 409, error: "دۆخی داواکارییەکە گۆڕاوە." };
    }

    await recordPartnershipAudit(db, {
      eventType: "payout_approved",
      actorId: input.adminId || input.adminEmail,
      actorRole: "admin",
      teacherId: payout.teacher_id,
      payoutId: payout.id,
      previousStatus: "requested",
      newStatus: "approved",
      metadata: { amountIqd: payout.amount },
      now,
    });
  } else if (input.action === "reject") {
    if (payout.status !== "requested" && payout.status !== "approved") {
      return { ok: false, code: "INVALID_STATE_TRANSITION", status: 409, error: "دۆخی داواکارییەکە ڕەت ناکرێتەوە." };
    }
    if (payout.paid_at) {
      return { ok: false, code: "PAID_PAYOUT_IMMUTABLE", status: 409, error: "پارەدانێک کە جێبەجێ کراوە ڕەت ناکرێتەوە." };
    }

    const prevStatus = payout.status;
    const reason = (input.notes || "داواکاری پارەدان لەلایەن ئادمینەوە ڕەتکرایەوە.").trim().slice(0, 300);

    const res = await db
      .prepare(
        `UPDATE teacher_payouts
         SET status = 'rejected', admin_id = ?, admin_email = ?, processed_at = COALESCE(processed_at, ?), notes = ?, updated_at = ?
         WHERE id = ? AND status IN ('requested', 'approved') AND paid_at IS NULL`
      )
      .bind(input.adminId, input.adminEmail, now, reason, now, payout.id)
      .run();

    if (Number(res?.meta?.changes ?? 0) === 0) {
      return { ok: false, code: "CONCURRENT_ACTION_CONFLICT", status: 409, error: "دۆخی داواکارییەکە گۆڕاوە." };
    }

    // Release reserved commissions back to payable (unreserved)
    await db
      .prepare(
        `UPDATE commission_ledger
         SET payout_id = NULL, updated_at = ?
         WHERE payout_id = ? AND status = 'payable'`
      )
      .bind(now, payout.id)
      .run();

    await recordPartnershipAudit(db, {
      eventType: "payout_rejected",
      actorId: input.adminId || input.adminEmail,
      actorRole: "admin",
      teacherId: payout.teacher_id,
      payoutId: payout.id,
      previousStatus: prevStatus,
      newStatus: "rejected",
      metadata: { amountIqd: payout.amount, reason },
      now,
    });

    await syncTeacherBalances(db, payout.teacher_id, now);
  } else if (input.action === "paid") {
    // Strict state machine: only 'approved' payouts can transition to 'paid'
    if (payout.status !== "approved") {
      return {
        ok: false,
        code: "INVALID_STATE_TRANSITION",
        status: 409,
        error: "پێویستە سەرەتا داواکارییەکە پەسەند (Approve) بکرێت پێش تۆمارکردنی پارەدان.",
      };
    }

    const txRef = (input.transactionReference || "").trim();
    if (!txRef || txRef.length < 3) {
      return {
        ok: false,
        code: "MISSING_TRANSACTION_REFERENCE",
        status: 400,
        error: "ژمارەی سەرچاوەی مامەڵە (Transaction Reference) پێویستە بۆ تۆمارکردنی پارەدان.",
      };
    }

    // Verify reserved commissions for this payout still cover payout.amount
    const reservedRes = await db
      .prepare(
        `SELECT id, teacher_commission
         FROM commission_ledger
         WHERE teacher_id = ? AND payout_id = ? AND status = 'payable'
         ORDER BY created_at ASC`
      )
      .bind(payout.teacher_id, payout.id)
      .all<{ id: string; teacher_commission: number }>();

    const reservedEntries = reservedRes.results || [];
    const reservedSum = reservedEntries.reduce((s, r) => s + Number(r.teacher_commission), 0);

    if (reservedSum < payout.amount) {
      return {
        ok: false,
        code: "INSUFFICIENT_RESERVED_COMMISSIONS",
        status: 409,
        error: "کۆمیشنی تەرخانکراو بۆ ئەم داواکارییە تەواو نییە (لەوانەیە گەڕێندرابێتەوە).",
      };
    }

    for (const row of reservedEntries) {
      await db
        .prepare(
          `UPDATE commission_ledger
           SET status = 'paid', updated_at = ?
           WHERE id = ? AND payout_id = ? AND status = 'payable'`
        )
        .bind(now, row.id, payout.id)
        .run();
    }

    const payoutUpdate = await db
      .prepare(
        `UPDATE teacher_payouts
         SET status = 'paid', admin_id = ?, admin_email = ?, transaction_reference = ?,
             processed_at = COALESCE(processed_at, ?), paid_at = ?, notes = COALESCE(?, notes), updated_at = ?
         WHERE id = ? AND status = 'approved'`
      )
      .bind(input.adminId, input.adminEmail, txRef.slice(0, 120), now, now, input.notes?.trim() || null, now, payout.id)
      .run();

    if (Number(payoutUpdate?.meta?.changes ?? 0) === 0) {
      return { ok: false, code: "CONCURRENT_ACTION_CONFLICT", status: 409, error: "پارەدانەکە پێشتر جێبەجێ کراوە." };
    }

    await recordPartnershipAudit(db, {
      eventType: "payout_paid",
      actorId: input.adminId || input.adminEmail,
      actorRole: "admin",
      teacherId: payout.teacher_id,
      payoutId: payout.id,
      previousStatus: "approved",
      newStatus: "paid",
      metadata: {
        amountIqd: payout.amount,
        transactionReference: txRef.slice(0, 120),
        commissionsPaidCount: reservedEntries.length,
      },
      now,
    });

    await syncTeacherBalances(db, payout.teacher_id, now);
  }

  const updated = await db
    .prepare("SELECT * FROM teacher_payouts WHERE id = ?")
    .bind(payout.id)
    .first<TeacherPayoutRecord>();

  return { ok: true, payout: updated! };
}

/**
 * Fetches commission ledger entries linked to a specific payout (Admin inspection).
 */
export async function getPayoutCommissions(
  db: D1DatabaseLike,
  payoutId: string
): Promise<CommissionLedgerRecord[]> {
  const res = await db
    .prepare(
      `SELECT id, teacher_id, student_id, subscription_id, payment_id, plan_type,
              gross_amount, teacher_commission, platform_revenue, status, payout_id,
              reversal_reason, reversed_at, available_at, created_at, updated_at
       FROM commission_ledger
       WHERE payout_id = ?
       ORDER BY created_at ASC`
    )
    .bind(payoutId)
    .all<CommissionLedgerRecord>();
  return res.results || [];
}

/**
 * Admin operations overview: partners, ledger, payouts, summary totals, cron status, and recent audit events.
 */
export async function getAdminPartnershipOverview(
  db: D1DatabaseLike,
  now = Date.now()
): Promise<{
  partners: TeacherPartnerRecord[];
  ledger: (CommissionLedgerRecord & { teacher_name?: string; referral_code?: string })[];
  payouts: (TeacherPayoutRecord & { teacher_name?: string; referral_code?: string })[];
  summary: {
    totalPending: number;
    totalPayable: number;
    totalReserved: number;
    totalPaid: number;
    outstandingRequestsCount: number;
    approvedAwaitingExecutionCount: number;
    rejectedPayoutsCount: number;
  };
  scheduledStatus: {
    lastRun: ScheduledJobRunRecord | null;
    lastSuccessfulRun: ScheduledJobRunRecord | null;
  };
  auditLogs: PartnershipAuditRecord[];
}> {
  await releaseMatureCommissions(db, now);

  const partnersRes = await db
    .prepare("SELECT * FROM teacher_partners ORDER BY created_at DESC LIMIT 200")
    .all<TeacherPartnerRecord>();

  const ledgerRes = await db
    .prepare(
      `SELECT cl.*, tp.display_name AS teacher_name, tp.referral_code
       FROM commission_ledger cl
       JOIN teacher_partners tp ON tp.id = cl.teacher_id
       ORDER BY cl.created_at DESC
       LIMIT 200`
    )
    .all<CommissionLedgerRecord & { teacher_name?: string; referral_code?: string }>();

  const payoutsRes = await db
    .prepare(
      `SELECT p.*, tp.display_name AS teacher_name, tp.referral_code
       FROM teacher_payouts p
       JOIN teacher_partners tp ON tp.id = p.teacher_id
       ORDER BY p.requested_at DESC
       LIMIT 200`
    )
    .all<TeacherPayoutRecord & { teacher_name?: string; referral_code?: string }>();

  const partners = partnersRes.results || [];
  const payouts = payoutsRes.results || [];

  const summary = {
    totalPending: partners.reduce((s, p) => s + Number(p.pending_balance || 0), 0),
    totalPayable: partners.reduce((s, p) => s + Number(p.available_balance || 0), 0),
    totalReserved: partners.reduce((s, p) => s + Number(p.reserved_balance || 0), 0),
    totalPaid: partners.reduce((s, p) => s + Number(p.paid_balance || 0), 0),
    outstandingRequestsCount: payouts.filter((p) => p.status === "requested").length,
    approvedAwaitingExecutionCount: payouts.filter((p) => p.status === "approved").length,
    rejectedPayoutsCount: payouts.filter((p) => p.status === "rejected").length,
  };

  let lastRun: ScheduledJobRunRecord | null = null;
  let lastSuccessfulRun: ScheduledJobRunRecord | null = null;
  let auditLogs: PartnershipAuditRecord[] = [];

  try {
    lastRun = await db
      .prepare("SELECT * FROM scheduled_job_runs WHERE job_name = 'commission_release' ORDER BY started_at DESC LIMIT 1")
      .first<ScheduledJobRunRecord>();
    lastSuccessfulRun = await db
      .prepare(
        "SELECT * FROM scheduled_job_runs WHERE job_name = 'commission_release' AND status = 'completed' ORDER BY started_at DESC LIMIT 1"
      )
      .first<ScheduledJobRunRecord>();
  } catch {
    // Graceful fallback if migration 0012 not yet applied
  }

  try {
    const auditRes = await db
      .prepare("SELECT * FROM partnership_audit_log ORDER BY created_at DESC LIMIT 50")
      .all<PartnershipAuditRecord>();
    auditLogs = auditRes.results || [];
  } catch {
    // Graceful fallback if migration 0012 not yet applied
  }

  return {
    partners,
    ledger: ledgerRes.results || [],
    payouts,
    summary,
    scheduledStatus: { lastRun, lastSuccessfulRun },
    auditLogs,
  };
}
