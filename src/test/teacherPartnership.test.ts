import test, { describe } from "node:test";
import assert from "node:assert/strict";

process.env.NODE_ENV = "test";
process.env.ALLOW_TEST_AUTH_MOCK = "true";

import worker from "../worker/index.ts";
import type { D1DatabaseLike } from "../core/brain/storage/AdminD1Repository.ts";
import {
  calculateCommissionForPlan,
  COMMISSION_HOLD_MS,
  maskPhoneNumber,
  MIN_PAYOUT_IQD,
} from "../server/partnership/revenueRules.ts";
import { generateUniqueReferralCode, normalizeReferralCode } from "../server/partnership/referralCode.ts";
import {
  registerTeacherPartner,
  adminManageTeacherPartner,
  validateReferralCode,
  attributeStudentToTeacher,
  processVerifiedPaymentCommission,
  releaseMatureCommissions,
  reverseCommissionForPayment,
  getTeacherDashboardData,
  requestTeacherPayout,
  adminProcessPayout,
  type TeacherPartnerRecord,
  type StudentAttributionRecord,
  type CommissionLedgerRecord,
  type TeacherPayoutRecord,
} from "../server/partnership/partnershipService.ts";

interface MockReceipt {
  id: string;
  user_id: string;
  student_name: string;
  student_email: string;
  student_phone: string;
  plan_id: string;
  amount: string;
  receipt_code: string;
  status: "pending" | "approved" | "rejected";
  submitted_at: number;
  reviewed_at?: number;
  reviewed_by?: string;
}

interface MockSubscription {
  user_id: string;
  status: "trial" | "active" | "expired";
  trial_started_at: number;
  trial_ends_at: number;
  plan_id: string | null;
  updated_at: number;
}

function createPartnershipMockD1() {
  const store = {
    teacher_partners: [] as TeacherPartnerRecord[],
    student_attributions: [] as StudentAttributionRecord[],
    commission_ledger: [] as CommissionLedgerRecord[],
    teacher_payouts: [] as TeacherPayoutRecord[],
    payment_receipts: [] as MockReceipt[],
    subscriptions: new Map<string, MockSubscription>(),
    students: new Map<string, { id: string; firebase_uid: string; name: string; phone: string }>(),
  };

  const db: D1DatabaseLike = {
    prepare(sql: string) {
      let params: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          params = args;
          return stmt;
        },
        async first<T = Record<string, unknown>>() {
          const res = await stmt.all<T>();
          return (res.results && res.results[0]) || null;
        },
        async all<T = Record<string, unknown>>() {
          // teacher_partners queries
          if (sql.includes("FROM teacher_partners WHERE user_id = ?")) {
            const uid = String(params[0]);
            const found = store.teacher_partners.filter((p) => p.user_id === uid);
            return { results: found as unknown as T[] };
          }
          if (sql.includes("FROM teacher_partners WHERE id = ?")) {
            const id = String(params[0]);
            const found = store.teacher_partners.filter((p) => p.id === id);
            return { results: found as unknown as T[] };
          }
          if (sql.includes("FROM teacher_partners WHERE LOWER(TRIM(referral_code)) = LOWER(TRIM(?))")) {
            const code = String(params[0]).trim().toLowerCase();
            const found = store.teacher_partners.filter((p) => p.referral_code.trim().toLowerCase() === code);
            return { results: found as unknown as T[] };
          }
          if (sql.includes("FROM teacher_partners ORDER BY created_at DESC")) {
            return { results: [...store.teacher_partners].sort((a, b) => b.created_at - a.created_at) as unknown as T[] };
          }

          // student_attributions queries
          if (sql.includes("FROM student_attributions sa") && sql.includes("JOIN teacher_partners tp")) {
            const studentId = String(params[0]);
            const attr = store.student_attributions.find((a) => a.student_id === studentId);
            if (!attr) return { results: [] };
            const teacher = store.teacher_partners.find((t) => t.id === attr.teacher_id);
            return {
              results: [
                {
                  referral_code: attr.referral_code,
                  attributed_at: attr.attributed_at,
                  attribution_status: attr.attribution_status,
                  display_name: teacher?.display_name || "",
                },
              ] as unknown as T[],
            };
          }
          if (sql.includes("FROM student_attributions WHERE student_id = ? AND attribution_status = 'active'")) {
            const studentId = String(params[0]);
            const found = store.student_attributions.filter(
              (a) => a.student_id === studentId && a.attribution_status === "active"
            );
            return { results: found as unknown as T[] };
          }
          if (sql.includes("FROM student_attributions WHERE student_id = ?")) {
            const studentId = String(params[0]);
            const found = store.student_attributions.filter((a) => a.student_id === studentId);
            return { results: found as unknown as T[] };
          }
          if (sql.includes("FROM student_attributions WHERE id = ?")) {
            const id = String(params[0]);
            return { results: store.student_attributions.filter((a) => a.id === id) as unknown as T[] };
          }
          if (sql.includes("FROM student_attributions sa") && sql.includes("WHERE sa.teacher_id = ?")) {
            const teacherId = String(params[0]);
            const rows = store.student_attributions
              .filter((a) => a.teacher_id === teacherId)
              .map((a) => {
                const stu = store.students.get(a.student_id);
                const sub = store.subscriptions.get(a.student_id);
                const earned = store.commission_ledger
                  .filter(
                    (c) =>
                      c.teacher_id === teacherId &&
                      c.student_id === a.student_id &&
                      ["pending", "payable", "paid"].includes(c.status)
                  )
                  .reduce((sum, c) => sum + c.teacher_commission, 0);
                return {
                  student_id: a.student_id,
                  attributed_at: a.attributed_at,
                  student_name: stu?.name || null,
                  student_phone: stu?.phone || null,
                  sub_plan_id: sub?.plan_id || null,
                  sub_status: sub?.status || null,
                  earned_commission: earned,
                };
              });
            return { results: rows as unknown as T[] };
          }

          // commission_ledger queries
          if (sql.includes("FROM commission_ledger WHERE payment_id = ?")) {
            const pid = String(params[0]);
            return { results: store.commission_ledger.filter((c) => c.payment_id === pid) as unknown as T[] };
          }
          if (sql.includes("FROM commission_ledger WHERE id = ?")) {
            const id = String(params[0]);
            return { results: store.commission_ledger.filter((c) => c.id === id) as unknown as T[] };
          }
          if (sql.includes("SELECT DISTINCT teacher_id FROM commission_ledger WHERE status = 'pending' AND available_at <= ?")) {
            const now = Number(params[0]);
            const ids = Array.from(
              new Set(
                store.commission_ledger
                  .filter((c) => c.status === "pending" && c.available_at <= now)
                  .map((c) => c.teacher_id)
              )
            ).map((teacher_id) => ({ teacher_id }));
            return { results: ids as unknown as T[] };
          }
          if (sql.includes("FROM commission_ledger") && sql.includes("WHERE teacher_id = ? AND status = 'pending' AND available_at <= ?")) {
            const [tid, cutoff, limit] = params;
            const rows = store.commission_ledger
              .filter((c) => c.teacher_id === tid && c.status === "pending" && c.available_at <= Number(cutoff))
              .slice(0, Number(limit || 100));
            return { results: rows as unknown as T[] };
          }
          if (sql.includes("FROM commission_ledger") && sql.includes("WHERE status = 'pending' AND available_at <= ?")) {
            const [cutoff, limit] = params;
            const rows = store.commission_ledger
              .filter((c) => c.status === "pending" && c.available_at <= Number(cutoff))
              .slice(0, Number(limit || 100));
            return { results: rows as unknown as T[] };
          }
          if (sql.includes("SUM(CASE WHEN status IN ('pending', 'payable', 'paid') THEN teacher_commission")) {
            const teacherId = String(params[0]);
            const rows = store.commission_ledger.filter((c) => c.teacher_id === teacherId);
            const total_commission = rows
              .filter((c) => ["pending", "payable", "paid"].includes(c.status))
              .reduce((s, c) => s + c.teacher_commission, 0);
            const pending_balance = rows
              .filter((c) => c.status === "pending")
              .reduce((s, c) => s + c.teacher_commission, 0);
            const available_balance = rows
              .filter((c) => c.status === "payable" && !c.payout_id)
              .reduce((s, c) => s + c.teacher_commission, 0);
            const reserved_balance = rows
              .filter((c) => c.status === "payable" && Boolean(c.payout_id))
              .reduce((s, c) => s + c.teacher_commission, 0);
            const paid_balance = rows
              .filter((c) => c.status === "paid")
              .reduce((s, c) => s + c.teacher_commission, 0);
            const active_students = new Set(
              rows.filter((c) => ["pending", "payable", "paid"].includes(c.status)).map((c) => c.student_id)
            ).size;
            return {
              results: [
                { total_commission, pending_balance, available_balance, reserved_balance, paid_balance, active_students },
              ] as unknown as T[],
            };
          }
          if (sql.includes("FROM commission_ledger") && sql.includes("WHERE teacher_id = ? AND payout_id = ? AND status = 'payable'")) {
            const [tid, pid] = params;
            return {
              results: store.commission_ledger
                .filter((c) => c.teacher_id === tid && c.payout_id === pid && c.status === "payable") as unknown as T[],
            };
          }
          if (sql.includes("SELECT id, teacher_commission") && sql.includes("FROM commission_ledger")) {
            const teacherId = String(params[0]);
            const rows = store.commission_ledger
              .filter((c) => c.teacher_id === teacherId && c.status === "payable" && !c.payout_id)
              .sort((a, b) => a.created_at - b.created_at);
            return { results: rows as unknown as T[] };
          }
          if (sql.includes("FROM commission_ledger") && sql.includes("WHERE teacher_id = ?")) {
            const teacherId = String(params[0]);
            const rows = store.commission_ledger
              .filter((c) => c.teacher_id === teacherId)
              .sort((a, b) => b.created_at - a.created_at);
            return { results: rows as unknown as T[] };
          }
          if (sql.includes("FROM commission_ledger cl")) {
            const rows = store.commission_ledger.map((c) => {
              const tp = store.teacher_partners.find((t) => t.id === c.teacher_id);
              return { ...c, teacher_name: tp?.display_name, referral_code: tp?.referral_code };
            });
            return { results: rows as unknown as T[] };
          }

          // teacher_payouts queries
          if (sql.includes("SUM(amount) AS reserved") && sql.includes("FROM teacher_payouts")) {
            const teacherId = String(params[0]);
            const reserved = store.teacher_payouts
              .filter((p) => p.teacher_id === teacherId && ["requested", "approved"].includes(p.status))
              .reduce((s, p) => s + p.amount, 0);
            return { results: [{ reserved }] as unknown as T[] };
          }
          if (sql.includes("FROM teacher_payouts WHERE id = ?")) {
            const id = String(params[0]);
            return { results: store.teacher_payouts.filter((p) => p.id === id) as unknown as T[] };
          }
          if (sql.includes("FROM teacher_payouts") && sql.includes("WHERE teacher_id = ?")) {
            const teacherId = String(params[0]);
            return { results: store.teacher_payouts.filter((p) => p.teacher_id === teacherId) as unknown as T[] };
          }
          if (sql.includes("FROM teacher_payouts p")) {
            const rows = store.teacher_payouts.map((p) => {
              const tp = store.teacher_partners.find((t) => t.id === p.teacher_id);
              return { ...p, teacher_name: tp?.display_name, referral_code: tp?.referral_code };
            });
            return { results: rows as unknown as T[] };
          }

          // payment_receipts & subscriptions
          if (sql.includes("FROM payment_receipts WHERE user_id = ? AND status = 'approved'")) {
            const uid = String(params[0]);
            return {
              results: store.payment_receipts.filter((r) => r.user_id === uid && r.status === "approved") as unknown as T[],
            };
          }
          if (sql.includes("FROM payment_receipts WHERE id = ?")) {
            const id = String(params[0]);
            return { results: store.payment_receipts.filter((r) => r.id === id) as unknown as T[] };
          }
          if (sql.includes("FROM subscriptions WHERE user_id = ?")) {
            const uid = String(params[0]);
            const sub = store.subscriptions.get(uid);
            return { results: sub ? [sub as unknown as T] : [] };
          }

          return { results: [] };
        },
        async run() {
          if (sql.includes("INSERT INTO teacher_partners")) {
            const [
              id,
              user_id,
              display_name,
              phone,
              school_name,
              subject_specialty,
              referral_code,
              referral_link,
              created_at,
              updated_at,
            ] = params;
            if (store.teacher_partners.some((p) => p.user_id === user_id)) {
              throw new Error("UNIQUE constraint failed: teacher_partners.user_id");
            }
            store.teacher_partners.push({
              id: String(id),
              user_id: String(user_id),
              display_name: String(display_name),
              phone: phone ? String(phone) : null,
              school_name: school_name ? String(school_name) : null,
              subject_specialty: subject_specialty ? String(subject_specialty) : null,
              referral_code: String(referral_code),
              referral_link: String(referral_link),
              status: "pending",
              total_students: 0,
              active_students: 0,
              total_commission: 0,
              available_balance: 0,
              reserved_balance: 0,
              pending_balance: 0,
              paid_balance: 0,
              created_at: Number(created_at),
              approved_at: null,
              updated_at: Number(updated_at),
            });
            return { success: true, meta: { changes: 1 } };
          }

          if (sql.includes("UPDATE teacher_partners") && sql.includes("SET status = ?")) {
            const [status, approved_at, rejection_reason, reviewed_by, updated_at, id] = params;
            const p = store.teacher_partners.find((t) => t.id === id);
            if (!p) return { success: true, meta: { changes: 0 } };
            p.status = status as TeacherPartnerRecord["status"];
            p.approved_at = approved_at !== null ? Number(approved_at) : null;
            p.rejection_reason = rejection_reason !== null ? String(rejection_reason) : null;
            p.reviewed_by = String(reviewed_by);
            p.updated_at = Number(updated_at);
            return { success: true, meta: { changes: 1 } };
          }

          if (sql.includes("UPDATE teacher_partners") && sql.includes("SET total_students =")) {
            const [teacherId, updatedAt, id] = params;
            const p = store.teacher_partners.find((t) => t.id === id);
            if (p) {
              p.total_students = store.student_attributions.filter(
                (a) => a.teacher_id === teacherId && a.attribution_status === "active"
              ).length;
              p.updated_at = Number(updatedAt);
            }
            return { success: true, meta: { changes: p ? 1 : 0 } };
          }

          if (sql.includes("UPDATE teacher_partners") && sql.includes("SET total_commission = ?")) {
            const [total_commission, pending_balance, available_balance, reserved_balance, paid_balance, active_students, tid, updated_at, id] =
              params;
            const p = store.teacher_partners.find((t) => t.id === id);
            if (p) {
              p.total_commission = Number(total_commission);
              p.pending_balance = Number(pending_balance);
              p.available_balance = Number(available_balance);
              p.reserved_balance = Number(reserved_balance);
              p.paid_balance = Number(paid_balance);
              p.active_students = Number(active_students);
              p.total_students = store.student_attributions.filter(
                (a) => a.teacher_id === tid && a.attribution_status === "active"
              ).length;
              p.updated_at = Number(updated_at);
            }
            return { success: true, meta: { changes: p ? 1 : 0 } };
          }

          if (sql.includes("INSERT INTO student_attributions")) {
            const [id, student_id, teacher_id, referral_code, attributed_at, source, created_at] = params;
            if (store.student_attributions.some((a) => a.student_id === student_id)) {
              throw new Error("UNIQUE constraint failed: student_attributions.student_id");
            }
            store.student_attributions.push({
              id: String(id),
              student_id: String(student_id),
              teacher_id: String(teacher_id),
              referral_code: String(referral_code),
              attributed_at: Number(attributed_at),
              attribution_status: "active",
              source: source as "link" | "manual" | "registration",
              created_at: Number(created_at),
            });
            return { success: true, meta: { changes: 1 } };
          }

          if (sql.includes("INSERT INTO commission_ledger")) {
            const [
              id,
              teacher_id,
              student_id,
              subscription_id,
              payment_id,
              plan_type,
              gross_amount,
              teacher_commission,
              platform_revenue,
              available_at,
              created_at,
              updated_at,
            ] = params;
            if (store.commission_ledger.some((c) => c.payment_id === payment_id)) {
              throw new Error("UNIQUE constraint failed: commission_ledger.payment_id");
            }
            store.commission_ledger.push({
              id: String(id),
              teacher_id: String(teacher_id),
              student_id: String(student_id),
              subscription_id: String(subscription_id),
              payment_id: String(payment_id),
              plan_type: plan_type as "monthly" | "annual",
              gross_amount: Number(gross_amount),
              teacher_commission: Number(teacher_commission),
              platform_revenue: Number(platform_revenue),
              status: "pending",
              payout_id: null,
              reversal_reason: null,
              reversed_at: null,
              available_at: Number(available_at),
              created_at: Number(created_at),
              updated_at: Number(updated_at),
            });
            return { success: true, meta: { changes: 1 } };
          }

          if (sql.includes("SET status = 'payable', updated_at = ?") && sql.includes("WHERE id = ? AND status = 'pending' AND available_at <= ?")) {
            const [now, id, cutoff] = params;
            const c = store.commission_ledger.find((e) => e.id === id && e.status === "pending" && e.available_at <= Number(cutoff));
            if (c) {
              c.status = "payable";
              c.updated_at = Number(now);
              return { success: true, meta: { changes: 1 } };
            }
            return { success: true, meta: { changes: 0 } };
          }

          if (sql.includes("SET payout_id = ?, updated_at = ?") && sql.includes("WHERE id = ? AND status = 'payable' AND payout_id IS NULL")) {
            const [payout_id, updated_at, id] = params;
            const c = store.commission_ledger.find((e) => e.id === id && e.status === "payable" && !e.payout_id);
            if (c) {
              c.payout_id = String(payout_id);
              c.updated_at = Number(updated_at);
              return { success: true, meta: { changes: 1 } };
            }
            return { success: true, meta: { changes: 0 } };
          }

          if (sql.includes("SET status = 'reversed'")) {
            const [reason, reversed_at, updated_at, id] = params;
            const c = store.commission_ledger.find((e) => e.id === id && ["pending", "payable"].includes(e.status));
            if (c) {
              c.status = "reversed";
              c.payout_id = null;
              c.reversal_reason = String(reason);
              c.reversed_at = Number(reversed_at);
              c.updated_at = Number(updated_at);
              return { success: true, meta: { changes: 1 } };
            }
            return { success: true, meta: { changes: 0 } };
          }

          if (sql.includes("SET status = 'paid', updated_at = ?") && sql.includes("WHERE id = ? AND payout_id = ? AND status = 'payable'")) {
            const [updated_at, id, payout_id] = params;
            const c = store.commission_ledger.find((e) => e.id === id && e.payout_id === payout_id && e.status === "payable");
            if (c) {
              c.status = "paid";
              c.updated_at = Number(updated_at);
              return { success: true, meta: { changes: 1 } };
            }
            return { success: true, meta: { changes: 0 } };
          }

          if (sql.includes("INSERT INTO teacher_payouts")) {
            const [id, teacher_id, amount, accounting_month, notes, requested_at, updated_at] = params;
            if (Number(amount) < 25000) {
              throw new Error("CHECK constraint failed: amount >= 25000");
            }
            store.teacher_payouts.push({
              id: String(id),
              teacher_id: String(teacher_id),
              amount: Number(amount),
              status: "requested",
              accounting_month: String(accounting_month),
              notes: notes ? String(notes) : null,
              requested_at: Number(requested_at),
              updated_at: Number(updated_at),
            });
            return { success: true, meta: { changes: 1 } };
          }

          if (sql.includes("UPDATE teacher_payouts") && sql.includes("SET status = 'approved'")) {
            const [admin_id, admin_email, processed_at, notes, updated_at, id] = params;
            const p = store.teacher_payouts.find((x) => x.id === id && x.status === "requested");
            if (p) {
              p.status = "approved";
              p.admin_id = String(admin_id);
              p.admin_email = String(admin_email);
              p.processed_at = Number(processed_at);
              if (notes) p.notes = String(notes);
              p.updated_at = Number(updated_at);
              return { success: true, meta: { changes: 1 } };
            }
            return { success: true, meta: { changes: 0 } };
          }

          if (sql.includes("UPDATE teacher_payouts") && sql.includes("SET status = 'rejected'")) {
            const [admin_id, admin_email, processed_at, notes, updated_at, id] = params;
            const p = store.teacher_payouts.find((x) => x.id === id && ["requested", "approved"].includes(x.status));
            if (p) {
              p.status = "rejected";
              p.admin_id = String(admin_id);
              p.admin_email = String(admin_email);
              p.processed_at = Number(processed_at);
              if (notes) p.notes = String(notes);
              p.updated_at = Number(updated_at);
              return { success: true, meta: { changes: 1 } };
            }
            return { success: true, meta: { changes: 0 } };
          }

          if (sql.includes("UPDATE teacher_payouts") && sql.includes("SET status = 'paid'")) {
            const [admin_id, admin_email, tx_ref, processed_at, paid_at, notes, updated_at, id] = params;
            const p = store.teacher_payouts.find((x) => x.id === id && ["requested", "approved"].includes(x.status));
            if (p) {
              p.status = "paid";
              p.admin_id = String(admin_id);
              p.admin_email = String(admin_email);
              p.transaction_reference = String(tx_ref);
              p.processed_at = p.processed_at ?? Number(processed_at);
              p.paid_at = Number(paid_at);
              if (notes) p.notes = String(notes);
              p.updated_at = Number(updated_at);
              return { success: true, meta: { changes: 1 } };
            }
            return { success: true, meta: { changes: 0 } };
          }

          if (sql.includes("UPDATE payment_receipts SET status = 'approved'")) {
            const [reviewed_at, reviewed_by, id] = params;
            const r = store.payment_receipts.find((x) => x.id === id && x.status === "pending");
            if (r) {
              r.status = "approved";
              r.reviewed_at = Number(reviewed_at);
              r.reviewed_by = String(reviewed_by);
              return { success: true, meta: { changes: 1 } };
            }
            return { success: true, meta: { changes: 0 } };
          }

          if (sql.includes("INSERT INTO subscriptions")) {
            const [user_id, trial_started_at, trial_ends_at, plan_id, updated_at] = params;
            store.subscriptions.set(String(user_id), {
              user_id: String(user_id),
              status: "active",
              trial_started_at: Number(trial_started_at),
              trial_ends_at: Number(trial_ends_at),
              plan_id: String(plan_id),
              updated_at: Number(updated_at),
            });
            return { success: true, meta: { changes: 1 } };
          }

          return { success: true, meta: { changes: 1 } };
        },
      };
      return stmt;
    },
    async batch(stmts: Array<{ run(): Promise<unknown> }>) {
      const results = [];
      for (const s of stmts) {
        results.push(await s.run());
      }
      return results;
    },
  };

  return { db, store };
}

function makeMockToken(uid: string, email: string, role?: string) {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", kid: "test" })).toString("base64url");
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      sub: uid,
      email,
      role: role || "user",
      admin: role === "admin",
      aud: "gen-lang-client-0009572581",
      iss: "https://securetoken.google.com/gen-lang-client-0009572581",
      iat: nowSec - 60,
      exp: nowSec + 3600,
    })
  ).toString("base64url");
  return `${header}.${payload}.mock-sig`;
}

describe("ZANA PATCH 001 — Teacher Partnership & Revenue Sharing", () => {
  test("1-3. Teacher registration, admin approval, and referral code uniqueness", async () => {
    const { db } = createPartnershipMockD1();

    const reg1 = await registerTeacherPartner(db, {
      userId: "teacher-1",
      displayName: "Karwan Ahmad",
      phone: "07501112233",
    });
    assert.equal(reg1.ok, true);
    if (!reg1.ok) return;
    assert.equal(reg1.partner.status, "pending");
    assert.ok(reg1.partner.referral_code.length >= 4);
    assert.ok(!reg1.partner.referral_link.includes("teacher-1"), "Public referral URL must not expose internal user ID");
    assert.ok(!reg1.partner.referral_link.includes(reg1.partner.id), "Public referral URL must not expose internal partner ID");

    // Pending teacher cannot validate as active referral
    const preApproval = await validateReferralCode(db, reg1.partner.referral_code.toLowerCase());
    assert.equal(preApproval.valid, false);

    // Admin approves teacher
    const approved = await adminManageTeacherPartner(db, {
      teacherId: reg1.partner.id,
      action: "approve",
      adminUid: "admin-1",
      adminEmail: "addmin.official.idg@gmail.com",
    });
    assert.equal(approved.ok, true);
    if (!approved.ok) return;
    assert.equal(approved.partner.status, "approved");

    // Case-insensitive validation succeeds after approval
    const postApproval = await validateReferralCode(db, reg1.partner.referral_code.toLowerCase());
    assert.equal(postApproval.valid, true);
    assert.equal(postApproval.teacherDisplayName, "Karwan Ahmad");

    // Referral code uniqueness across teachers
    const seen = new Set<string>([reg1.partner.referral_code]);
    const code2 = await generateUniqueReferralCode("Karwan Ahmad", async (c) => seen.has(c));
    assert.notEqual(code2, reg1.partner.referral_code);
    assert.equal(normalizeReferralCode("  abc_123 "), "ABC_123");
  });

  test("4-6. Referral attribution, first-code-wins, and self-referral prevention", async () => {
    const { db } = createPartnershipMockD1();

    const t1 = await registerTeacherPartner(db, { userId: "t-1", displayName: "Teacher One" });
    const t2 = await registerTeacherPartner(db, { userId: "t-2", displayName: "Teacher Two" });
    assert.equal(t1.ok && t2.ok, true);
    if (!t1.ok || !t2.ok) return;

    await adminManageTeacherPartner(db, { teacherId: t1.partner.id, action: "approve", adminEmail: "addmin.official.idg@gmail.com" });
    await adminManageTeacherPartner(db, { teacherId: t2.partner.id, action: "approve", adminEmail: "addmin.official.idg@gmail.com" });

    // Self-referral blocked
    const selfRef = await attributeStudentToTeacher(db, {
      studentId: "t-1",
      referralCode: t1.partner.referral_code,
    });
    assert.equal(selfRef.ok, false);
    if (!selfRef.ok) assert.equal(selfRef.code, "SELF_REFERRAL_FORBIDDEN");

    // Valid attribution succeeds
    const attr1 = await attributeStudentToTeacher(db, {
      studentId: "stu-1",
      referralCode: t1.partner.referral_code.toLowerCase(),
      source: "link",
    });
    assert.equal(attr1.ok, true);

    // First-code-wins: second teacher cannot overwrite
    const attr2 = await attributeStudentToTeacher(db, {
      studentId: "stu-1",
      referralCode: t2.partner.referral_code,
      source: "manual",
    });
    assert.equal(attr2.ok, false);
    if (!attr2.ok) assert.equal(attr2.code, "ATTRIBUTION_ALREADY_EXISTS");
  });

  test("7-11. Monthly & annual integer IQD commissions, 14-day hold, refund reversal, and duplicate payment prevention", async () => {
    const { db } = createPartnershipMockD1();
    const t0 = 1_700_000_000_000;

    // Exact integer split verification
    const monthly = calculateCommissionForPlan("monthly");
    assert.deepEqual(monthly, { planType: "monthly", grossAmount: 15000, platformRevenue: 10000, teacherCommission: 5000 });
    const annual = calculateCommissionForPlan("yearly");
    assert.deepEqual(annual, { planType: "annual", grossAmount: 95000, platformRevenue: 65000, teacherCommission: 30000 });

    const t1 = await registerTeacherPartner(db, { userId: "t-rev", displayName: "Teacher Rev", now: t0 });
    assert.equal(t1.ok, true);
    if (!t1.ok) return;
    await adminManageTeacherPartner(db, { teacherId: t1.partner.id, action: "approve", adminEmail: "addmin.official.idg@gmail.com", now: t0 });

    await attributeStudentToTeacher(db, { studentId: "stu-m", referralCode: t1.partner.referral_code, now: t0 });
    await attributeStudentToTeacher(db, { studentId: "stu-a", referralCode: t1.partner.referral_code, now: t0 });

    // Unattributed student produces no commission
    const noAttr = await processVerifiedPaymentCommission(db, {
      paymentId: "pay-unattr",
      studentId: "stu-none",
      subscriptionId: "stu-none",
      planId: "monthly",
      verifiedAt: t0,
    });
    assert.equal(noAttr.created, false);

    // Monthly commission created & held for 14 days
    const cMonthly = await processVerifiedPaymentCommission(db, {
      paymentId: "pay-m-1",
      studentId: "stu-m",
      subscriptionId: "stu-m",
      planId: "monthly",
      verifiedAt: t0,
    });
    assert.equal(cMonthly.created, true);
    assert.equal(cMonthly.ledgerEntry?.teacher_commission, 5000);
    assert.equal(cMonthly.ledgerEntry?.platform_revenue, 10000);
    assert.equal(cMonthly.ledgerEntry?.status, "pending");
    assert.equal(cMonthly.ledgerEntry?.available_at, t0 + COMMISSION_HOLD_MS);

    // Duplicate payment ID prevented (idempotency)
    const dup = await processVerifiedPaymentCommission(db, {
      paymentId: "pay-m-1",
      studentId: "stu-m",
      subscriptionId: "stu-m",
      planId: "monthly",
      verifiedAt: t0 + 1000,
    });
    assert.equal(dup.created, false);
    assert.equal(dup.reason, "duplicate_payment_id");

    // Annual commission created
    const cAnnual = await processVerifiedPaymentCommission(db, {
      paymentId: "pay-a-1",
      studentId: "stu-a",
      subscriptionId: "stu-a",
      planId: "yearly",
      verifiedAt: t0,
    });
    assert.equal(cAnnual.created, true);
    assert.equal(cAnnual.ledgerEntry?.teacher_commission, 30000);
    assert.equal(cAnnual.ledgerEntry?.platform_revenue, 65000);

    // Before 14 days: still pending
    const releasedEarly = await releaseMatureCommissions(db, t0 + COMMISSION_HOLD_MS - 1000);
    assert.equal(releasedEarly, 0);

    // At 14 days: transitions to payable
    const released = await releaseMatureCommissions(db, t0 + COMMISSION_HOLD_MS);
    assert.equal(released, 2);

    // Refund reversal on monthly payment
    const reversed = await reverseCommissionForPayment(db, { paymentId: "pay-m-1", reason: "Customer refund", now: t0 + COMMISSION_HOLD_MS + 100 });
    assert.equal(reversed.ok, true);
    if (!reversed.ok) return;
    assert.equal(reversed.ledgerEntry.status, "reversed");

    const dash = await getTeacherDashboardData(db, "t-rev", t0 + COMMISSION_HOLD_MS + 200);
    assert.equal(dash.partner?.available_balance, 30000);
    assert.equal(dash.partner?.pending_balance, 0);
  });

  test("12-14. Security boundaries, phone masking, and payout threshold validation", async () => {
    const { db, store } = createPartnershipMockD1();
    const t0 = 1_700_000_000_000;

    assert.equal(maskPhoneNumber("+9647501234567"), "+964 750 *** 4567");
    assert.equal(maskPhoneNumber("07709876543"), "0770 *** 6543");

    // Unauthorized access via worker routes
    const unauthMe = await worker.fetch(
      new Request("https://zana.idggov.tech/api/partners/me", { method: "GET" }),
      { DB: db, ALLOWED_ORIGINS: "https://zana.idggov.tech", FIREBASE_PROJECT_ID: "gen-lang-client-0009572581" } as never
    );
    assert.equal(unauthMe.status, 401);

    const studentToken = makeMockToken("student-x", "studentx@example.com");
    const nonAdminApprove = await worker.fetch(
      new Request("https://zana.idggov.tech/api/admin/partners/action", {
        method: "POST",
        headers: { Authorization: `Bearer ${studentToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ teacherId: "tp_1", action: "approve" }),
      }),
      { DB: db, ALLOWED_ORIGINS: "https://zana.idggov.tech", FIREBASE_PROJECT_ID: "gen-lang-client-0009572581" } as never
    );
    assert.equal(nonAdminApprove.status, 403);

    // Full end-to-end through worker: register teacher, approve, attribute student, approve receipt -> commission
    const teacherToken = makeMockToken("teacher-e2e", "teacher@example.com");
    const adminToken = makeMockToken("admin-e2e", "addmin.official.idg@gmail.com", "admin");
    const env = {
      DB: db,
      ALLOWED_ORIGINS: "https://zana.idggov.tech",
      FIREBASE_PROJECT_ID: "gen-lang-client-0009572581",
      ADMIN_EMAILS: "addmin.official.idg@gmail.com",
    } as never;

    const regRes = await worker.fetch(
      new Request("https://zana.idggov.tech/api/partners/register", {
        method: "POST",
        headers: { Authorization: `Bearer ${teacherToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: "Mamosta Zana" }),
      }),
      env
    );
    assert.equal(regRes.status, 201);
    const regJson = (await regRes.json()) as { partner: TeacherPartnerRecord };

    // Teacher cannot approve themselves via admin route
    const selfApproveRes = await worker.fetch(
      new Request("https://zana.idggov.tech/api/admin/partners/action", {
        method: "POST",
        headers: { Authorization: `Bearer ${teacherToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ teacherId: regJson.partner.id, action: "approve" }),
      }),
      env
    );
    assert.equal(selfApproveRes.status, 403);

    // Admin approves teacher
    const approvePartnerRes = await worker.fetch(
      new Request("https://zana.idggov.tech/api/admin/partners/action", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ teacherId: regJson.partner.id, action: "approve" }),
      }),
      env
    );
    assert.equal(approvePartnerRes.status, 200);

    // Student with phone number attributes to teacher
    store.students.set("student-e2e", {
      id: "student-e2e",
      firebase_uid: "student-e2e",
      name: "Diyari Bakhtiyar",
      phone: "+9647501234567",
    });
    const stuToken = makeMockToken("student-e2e", "diyari@example.com");
    const attrRes = await worker.fetch(
      new Request("https://zana.idggov.tech/api/referrals/attribute", {
        method: "POST",
        headers: { Authorization: `Bearer ${stuToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ referralCode: regJson.partner.referral_code, source: "link" }),
      }),
      env
    );
    assert.equal(attrRes.status, 200);

    // Admin approves student's yearly receipt -> triggers 30,000 IQD commission
    store.payment_receipts.push({
      id: "rcpt_e2e_1",
      user_id: "student-e2e",
      student_name: "Diyari Bakhtiyar",
      student_email: "diyari@example.com",
      student_phone: "+9647501234567",
      plan_id: "yearly",
      amount: "95,000",
      receipt_code: "FP123456",
      status: "pending",
      submitted_at: t0,
    });

    const receiptApproveRes = await worker.fetch(
      new Request("https://zana.idggov.tech/api/admin/payment-receipts/action", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ receiptId: "rcpt_e2e_1", action: "approve" }),
      }),
      env
    );
    assert.equal(receiptApproveRes.status, 200);
    const receiptJson = (await receiptApproveRes.json()) as { ok: boolean; commissionCreated?: boolean; commissionRetryable?: boolean };
    assert.equal(receiptJson.commissionCreated, true);
    assert.equal(receiptJson.commissionRetryable, false);

    // Admin replay is idempotent: the approved receipt cannot create a second ledger row.
    const replayRes = await worker.fetch(
      new Request("https://zana.idggov.tech/api/admin/commissions/replay", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ receiptId: "rcpt_e2e_1" }),
      }),
      env
    );
    assert.equal(replayRes.status, 200);
    const replayJson = (await replayRes.json()) as { ok: boolean; created: boolean; reason?: string };
    assert.equal(replayJson.ok, true);
    assert.equal(replayJson.created, false);
    assert.equal(replayJson.reason, "duplicate_payment_id");
    assert.equal(store.commission_ledger.filter((entry) => entry.payment_id === "rcpt_e2e_1").length, 1);

    // Teacher dashboard masks phone number
    const meRes = await worker.fetch(
      new Request("https://zana.idggov.tech/api/partners/me", {
        method: "GET",
        headers: { Authorization: `Bearer ${teacherToken}` },
      }),
      env
    );
    assert.equal(meRes.status, 200);
    const meJson = (await meRes.json()) as { students: Array<{ maskedPhone: string }> };
    assert.equal(meJson.students[0].maskedPhone, "+964 750 *** 4567");
    assert.ok(!JSON.stringify(meJson).includes("+9647501234567"), "Full student phone number must never be exposed to teacher");

    // Payout threshold validation (< 25,000 IQD rejected)
    await releaseMatureCommissions(db, Date.now() + COMMISSION_HOLD_MS + 1000);
    const belowMin = await requestTeacherPayout(db, { userId: "teacher-e2e", amount: MIN_PAYOUT_IQD - 1000 });
    assert.equal(belowMin.ok, false);
    if (!belowMin.ok) assert.equal(belowMin.code, "BELOW_MINIMUM_PAYOUT");

    // Valid payout >= 25,000 IQD succeeds: requested -> approved -> paid (no double payout)
    const validPayout = await requestTeacherPayout(db, { userId: "teacher-e2e", amount: 30000 });
    assert.equal(validPayout.ok, true);
    if (!validPayout.ok) return;

    const approvedPayout = await adminProcessPayout(db, {
      payoutId: validPayout.payout.id,
      action: "approve",
      adminId: "admin-e2e",
      adminEmail: "addmin.official.idg@gmail.com",
    });
    assert.equal(approvedPayout.ok, true);

    const paidRes = await adminProcessPayout(db, {
      payoutId: validPayout.payout.id,
      action: "paid",
      adminId: "admin-e2e",
      adminEmail: "addmin.official.idg@gmail.com",
      transactionReference: "FP-PAYOUT-001",
    });
    assert.equal(paidRes.ok, true);
    if (!paidRes.ok) return;
    assert.equal(paidRes.payout.status, "paid");

    // Second payout attempt on same already-paid balance fails
    const secondPayout = await requestTeacherPayout(db, { userId: "teacher-e2e", amount: 25000 });
    assert.equal(secondPayout.ok, false);
    if (!secondPayout.ok) assert.equal(secondPayout.code, "INSUFFICIENT_PAYABLE_BALANCE");
  });
});
