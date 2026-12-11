import test, { describe } from "node:test";
import assert from "node:assert/strict";

process.env.NODE_ENV = "test";
process.env.ALLOW_TEST_AUTH_MOCK = "true";

import worker from "../worker/index.ts";
import type { D1DatabaseLike } from "../core/brain/storage/AdminD1Repository.ts";
import { COMMISSION_HOLD_MS, MIN_PAYOUT_IQD } from "../server/partnership/revenueRules.ts";
import {
  registerTeacherPartner,
  adminManageTeacherPartner,
  attributeStudentToTeacher,
  processVerifiedPaymentCommission,
  releaseMatureCommissions,
  runScheduledCommissionRelease,
  reverseCommissionForPayment,
  requestTeacherPayout,
  adminProcessPayout,
  getAdminPartnershipOverview,
  type TeacherPartnerRecord,
  type StudentAttributionRecord,
  type CommissionLedgerRecord,
  type TeacherPayoutRecord,
  type PartnershipAuditRecord,
  type ScheduledJobRunRecord,
} from "../server/partnership/partnershipService.ts";

function createPatch002MockD1(options: { failCommissionId?: string } = {}) {
  const store = {
    teacher_partners: [] as TeacherPartnerRecord[],
    student_attributions: [] as StudentAttributionRecord[],
    commission_ledger: [] as CommissionLedgerRecord[],
    teacher_payouts: [] as TeacherPayoutRecord[],
    partnership_audit_log: [] as PartnershipAuditRecord[],
    scheduled_job_runs: [] as ScheduledJobRunRecord[],
    payment_receipts: [] as Array<{ id: string; user_id: string; status: string }>,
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
          if (sql.includes("FROM teacher_partners WHERE user_id = ?")) {
            return { results: store.teacher_partners.filter((p) => p.user_id === params[0]) as unknown as T[] };
          }
          if (sql.includes("FROM teacher_partners WHERE id = ?")) {
            return { results: store.teacher_partners.filter((p) => p.id === params[0]) as unknown as T[] };
          }
          if (sql.includes("FROM teacher_partners WHERE LOWER(TRIM(referral_code)) = LOWER(TRIM(?))")) {
            const code = String(params[0]).trim().toLowerCase();
            return {
              results: store.teacher_partners.filter((p) => p.referral_code.trim().toLowerCase() === code) as unknown as T[],
            };
          }
          if (sql.includes("FROM teacher_partners ORDER BY created_at DESC")) {
            return { results: [...store.teacher_partners].sort((a, b) => b.created_at - a.created_at) as unknown as T[] };
          }
          if (sql.includes("FROM student_attributions WHERE student_id = ?")) {
            return { results: store.student_attributions.filter((a) => a.student_id === params[0]) as unknown as T[] };
          }
          if (sql.includes("FROM student_attributions WHERE id = ?")) {
            return { results: store.student_attributions.filter((a) => a.id === params[0]) as unknown as T[] };
          }
          if (sql.includes("FROM payment_receipts WHERE user_id = ? AND status = 'approved'")) {
            return {
              results: store.payment_receipts.filter((r) => r.user_id === params[0] && r.status === "approved") as unknown as T[],
            };
          }
          if (sql.includes("FROM commission_ledger WHERE payment_id = ?")) {
            return { results: store.commission_ledger.filter((c) => c.payment_id === params[0]) as unknown as T[] };
          }
          if (sql.includes("FROM commission_ledger WHERE id = ?")) {
            return { results: store.commission_ledger.filter((c) => c.id === params[0]) as unknown as T[] };
          }
          if (sql.includes("FROM commission_ledger") && sql.includes("WHERE teacher_id = ? AND status = 'pending' AND available_at <= ?")) {
            const [tid, cutoff, limit] = params;
            const rows = store.commission_ledger
              .filter((c) => c.teacher_id === tid && c.status === "pending" && c.available_at <= Number(cutoff))
              .sort((a, b) => a.available_at - b.available_at || a.created_at - b.created_at)
              .slice(0, Number(limit || 100));
            return { results: rows as unknown as T[] };
          }
          if (sql.includes("FROM commission_ledger") && sql.includes("WHERE status = 'pending' AND available_at <= ?")) {
            const [cutoff, limit] = params;
            const rows = store.commission_ledger
              .filter((c) => c.status === "pending" && c.available_at <= Number(cutoff))
              .sort((a, b) => a.available_at - b.available_at || a.created_at - b.created_at)
              .slice(0, Number(limit || 100));
            return { results: rows as unknown as T[] };
          }
          if (sql.includes("SUM(CASE WHEN status IN ('pending', 'payable', 'paid') THEN teacher_commission")) {
            const tid = String(params[0]);
            const rows = store.commission_ledger.filter((c) => c.teacher_id === tid);
            return {
              results: [
                {
                  total_commission: rows
                    .filter((c) => ["pending", "payable", "paid"].includes(c.status))
                    .reduce((s, c) => s + c.teacher_commission, 0),
                  pending_balance: rows.filter((c) => c.status === "pending").reduce((s, c) => s + c.teacher_commission, 0),
                  available_balance: rows
                    .filter((c) => c.status === "payable" && !c.payout_id)
                    .reduce((s, c) => s + c.teacher_commission, 0),
                  reserved_balance: rows
                    .filter((c) => c.status === "payable" && Boolean(c.payout_id))
                    .reduce((s, c) => s + c.teacher_commission, 0),
                  paid_balance: rows.filter((c) => c.status === "paid").reduce((s, c) => s + c.teacher_commission, 0),
                  active_students: new Set(
                    rows.filter((c) => ["pending", "payable", "paid"].includes(c.status)).map((c) => c.student_id)
                  ).size,
                },
              ] as unknown as T[],
            };
          }
          if (sql.includes("FROM commission_ledger") && sql.includes("WHERE teacher_id = ? AND status = 'payable' AND payout_id IS NULL")) {
            const tid = String(params[0]);
            return {
              results: store.commission_ledger
                .filter((c) => c.teacher_id === tid && c.status === "payable" && !c.payout_id)
                .sort((a, b) => a.created_at - b.created_at) as unknown as T[],
            };
          }
          if (sql.includes("FROM commission_ledger") && sql.includes("WHERE teacher_id = ? AND payout_id = ? AND status = 'payable'")) {
            const [tid, pid] = params;
            return {
              results: store.commission_ledger
                .filter((c) => c.teacher_id === tid && c.payout_id === pid && c.status === "payable")
                .sort((a, b) => a.created_at - b.created_at) as unknown as T[],
            };
          }
          if (sql.includes("FROM commission_ledger cl")) {
            return {
              results: store.commission_ledger.map((c) => {
                const tp = store.teacher_partners.find((t) => t.id === c.teacher_id);
                return { ...c, teacher_name: tp?.display_name, referral_code: tp?.referral_code };
              }) as unknown as T[],
            };
          }
          if (sql.includes("FROM teacher_payouts WHERE id = ?")) {
            return { results: store.teacher_payouts.filter((p) => p.id === params[0]) as unknown as T[] };
          }
          if (sql.includes("FROM teacher_payouts p")) {
            return {
              results: store.teacher_payouts.map((p) => {
                const tp = store.teacher_partners.find((t) => t.id === p.teacher_id);
                return { ...p, teacher_name: tp?.display_name, referral_code: tp?.referral_code };
              }) as unknown as T[],
            };
          }
          if (sql.includes("FROM scheduled_job_runs") && sql.includes("AND status = 'completed'")) {
            const rows = store.scheduled_job_runs
              .filter((r) => r.job_name === "commission_release" && r.status === "completed")
              .sort((a, b) => b.started_at - a.started_at);
            return { results: rows as unknown as T[] };
          }
          if (sql.includes("FROM scheduled_job_runs")) {
            const rows = [...store.scheduled_job_runs].sort((a, b) => b.started_at - a.started_at);
            return { results: rows as unknown as T[] };
          }
          if (sql.includes("FROM partnership_audit_log")) {
            const rows = [...store.partnership_audit_log].sort((a, b) => b.created_at - a.created_at);
            return { results: rows as unknown as T[] };
          }
          return { results: [] };
        },
        async run() {
          if (sql.includes("INSERT INTO partnership_audit_log")) {
            const [
              id,
              event_type,
              actor_id,
              actor_role,
              teacher_id,
              payout_id,
              commission_id,
              previous_status,
              new_status,
              metadata_json,
              created_at,
            ] = params;
            store.partnership_audit_log.push({
              id: String(id),
              event_type: String(event_type),
              actor_id: actor_id ? String(actor_id) : null,
              actor_role: actor_role as PartnershipAuditRecord["actor_role"],
              teacher_id: teacher_id ? String(teacher_id) : null,
              payout_id: payout_id ? String(payout_id) : null,
              commission_id: commission_id ? String(commission_id) : null,
              previous_status: previous_status ? String(previous_status) : null,
              new_status: new_status ? String(new_status) : null,
              metadata_json: metadata_json ? String(metadata_json) : null,
              created_at: Number(created_at),
            });
            return { success: true, meta: { changes: 1 } };
          }

          if (sql.includes("INSERT INTO scheduled_job_runs")) {
            const [id, started_at] = params;
            store.scheduled_job_runs.push({
              id: String(id),
              job_name: "commission_release",
              status: "running",
              processed_count: 0,
              released_count: 0,
              error_count: 0,
              started_at: Number(started_at),
            });
            return { success: true, meta: { changes: 1 } };
          }

          if (sql.includes("UPDATE scheduled_job_runs")) {
            const [status, processed_count, released_count, error_count, error_summary, completed_at, id] = params;
            const r = store.scheduled_job_runs.find((x) => x.id === id);
            if (r) {
              r.status = status as ScheduledJobRunRecord["status"];
              r.processed_count = Number(processed_count);
              r.released_count = Number(released_count);
              r.error_count = Number(error_count);
              r.error_summary = error_summary ? String(error_summary) : null;
              r.completed_at = Number(completed_at);
            }
            return { success: true, meta: { changes: r ? 1 : 0 } };
          }

          if (sql.includes("INSERT INTO teacher_partners")) {
            const [id, user_id, display_name, phone, school_name, subject_specialty, referral_code, referral_link, created_at, updated_at] =
              params;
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
            if (p) {
              p.status = status as TeacherPartnerRecord["status"];
              p.approved_at = approved_at !== null ? Number(approved_at) : null;
              p.rejection_reason = rejection_reason !== null ? String(rejection_reason) : null;
              p.reviewed_by = String(reviewed_by);
              p.updated_at = Number(updated_at);
            }
            return { success: true, meta: { changes: p ? 1 : 0 } };
          }

          if (sql.includes("UPDATE teacher_partners") && sql.includes("SET total_students =")) {
            const [tid, updatedAt, id] = params;
            const p = store.teacher_partners.find((t) => t.id === id);
            if (p) {
              p.total_students = store.student_attributions.filter((a) => a.teacher_id === tid).length;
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
              p.total_students = store.student_attributions.filter((a) => a.teacher_id === tid).length;
              p.updated_at = Number(updated_at);
            }
            return { success: true, meta: { changes: p ? 1 : 0 } };
          }

          if (sql.includes("INSERT INTO student_attributions")) {
            const [id, student_id, teacher_id, referral_code, attributed_at, source, created_at] = params;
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
            const [id, teacher_id, student_id, subscription_id, payment_id, plan_type, gross_amount, teacher_commission, platform_revenue, available_at, created_at, updated_at] =
              params;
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
            if (options.failCommissionId && id === options.failCommissionId) {
              throw new Error("Simulated partial DB failure");
            }
            const c = store.commission_ledger.find((x) => x.id === id && x.status === "pending" && x.available_at <= Number(cutoff));
            if (c) {
              c.status = "payable";
              c.updated_at = Number(now);
              return { success: true, meta: { changes: 1 } };
            }
            return { success: true, meta: { changes: 0 } };
          }

          if (sql.includes("SET payout_id = ?, updated_at = ?") && sql.includes("WHERE id = ? AND status = 'payable' AND payout_id IS NULL")) {
            const [payout_id, updated_at, id] = params;
            const c = store.commission_ledger.find((x) => x.id === id && x.status === "payable" && !x.payout_id);
            if (c) {
              c.payout_id = String(payout_id);
              c.updated_at = Number(updated_at);
              return { success: true, meta: { changes: 1 } };
            }
            return { success: true, meta: { changes: 0 } };
          }

          if (sql.includes("SET payout_id = NULL, updated_at = ?") && sql.includes("WHERE payout_id = ? AND id != ?")) {
            const [updated_at, payout_id, excludeId] = params;
            let changes = 0;
            for (const c of store.commission_ledger) {
              if (c.payout_id === payout_id && c.id !== excludeId && c.status === "payable") {
                c.payout_id = null;
                c.updated_at = Number(updated_at);
                changes++;
              }
            }
            return { success: true, meta: { changes } };
          }

          if (sql.includes("SET payout_id = NULL, updated_at = ?") && sql.includes("WHERE payout_id = ? AND status = 'payable'")) {
            const [updated_at, payout_id] = params;
            let changes = 0;
            for (const c of store.commission_ledger) {
              if (c.payout_id === payout_id && c.status === "payable") {
                c.payout_id = null;
                c.updated_at = Number(updated_at);
                changes++;
              }
            }
            return { success: true, meta: { changes } };
          }

          if (sql.includes("SET status = 'paid', updated_at = ?") && sql.includes("WHERE id = ? AND payout_id = ? AND status = 'payable'")) {
            const [updated_at, id, payout_id] = params;
            const c = store.commission_ledger.find((x) => x.id === id && x.payout_id === payout_id && x.status === "payable");
            if (c) {
              c.status = "paid";
              c.updated_at = Number(updated_at);
              return { success: true, meta: { changes: 1 } };
            }
            return { success: true, meta: { changes: 0 } };
          }

          if (sql.includes("SET status = 'reversed', payout_id = NULL")) {
            const [reason, reversed_at, updated_at, id] = params;
            const c = store.commission_ledger.find((x) => x.id === id && ["pending", "payable"].includes(x.status));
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

          if (sql.includes("INSERT INTO teacher_payouts")) {
            const [id, teacher_id, amount, accounting_month, notes, requested_at, updated_at] = params;
            store.teacher_payouts.push({
              id: String(id),
              teacher_id: String(teacher_id),
              amount: Number(amount),
              status: "requested",
              accounting_month: String(accounting_month),
              notes: notes ? String(notes) : null,
              requested_at: Number(requested_at),
              processed_at: null,
              paid_at: null,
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

          if (sql.includes("UPDATE teacher_payouts") && sql.includes("SET status = 'rejected'") && sql.includes("WHERE id = ? AND status IN ('requested', 'approved') AND paid_at IS NULL")) {
            const [admin_id, admin_email, processed_at, notes, updated_at, id] = params;
            const p = store.teacher_payouts.find(
              (x) => x.id === id && (x.status === "requested" || x.status === "approved") && !x.paid_at
            );
            if (p) {
              p.status = "rejected";
              p.admin_id = String(admin_id);
              p.admin_email = String(admin_email);
              p.processed_at = p.processed_at ?? Number(processed_at);
              p.notes = String(notes);
              p.updated_at = Number(updated_at);
              return { success: true, meta: { changes: 1 } };
            }
            return { success: true, meta: { changes: 0 } };
          }

          if (sql.includes("UPDATE teacher_payouts") && sql.includes("SET status = 'rejected'") && sql.includes("WHERE id = ? AND status IN ('requested', 'approved')")) {
            const [notes, processed_at, updated_at, id] = params;
            const p = store.teacher_payouts.find((x) => x.id === id && (x.status === "requested" || x.status === "approved"));
            if (p) {
              p.status = "rejected";
              p.notes = String(notes);
              p.processed_at = p.processed_at ?? Number(processed_at);
              p.updated_at = Number(updated_at);
              return { success: true, meta: { changes: 1 } };
            }
            return { success: true, meta: { changes: 0 } };
          }

          if (sql.includes("UPDATE teacher_payouts") && sql.includes("SET status = 'paid'")) {
            const [admin_id, admin_email, tx_ref, processed_at, paid_at, notes, updated_at, id] = params;
            const p = store.teacher_payouts.find((x) => x.id === id && x.status === "approved");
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

          return { success: true, meta: { changes: 1 } };
        },
      };
      return stmt;
    },
  };

  return { db, store };
}

function makeJwt(uid: string, email: string, role?: string) {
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
  return `${header}.${payload}.sig`;
}

describe("ZANA PATCH 002 — Commission Automation & Payout Operations", () => {
  test("1-6. Scheduled commission release: before/at 14 days, idempotency, bounded batch, partial failure, balance sync", async () => {
    const { db, store } = createPatch002MockD1();
    const t0 = 1_700_000_000_000;

    const tp = await registerTeacherPartner(db, { userId: "t-cron", displayName: "Cron Teacher", now: t0 });
    assert.equal(tp.ok, true);
    if (!tp.ok) return;
    await adminManageTeacherPartner(db, { teacherId: tp.partner.id, action: "approve", adminEmail: "addmin.official.idg@gmail.com", now: t0 });

    await attributeStudentToTeacher(db, { studentId: "s-1", referralCode: tp.partner.referral_code, now: t0 });
    await attributeStudentToTeacher(db, { studentId: "s-2", referralCode: tp.partner.referral_code, now: t0 });
    await attributeStudentToTeacher(db, { studentId: "s-3", referralCode: tp.partner.referral_code, now: t0 });

    await processVerifiedPaymentCommission(db, { paymentId: "p-1", studentId: "s-1", subscriptionId: "s-1", planId: "yearly", verifiedAt: t0 });
    await processVerifiedPaymentCommission(db, { paymentId: "p-2", studentId: "s-2", subscriptionId: "s-2", planId: "monthly", verifiedAt: t0 });
    await processVerifiedPaymentCommission(db, { paymentId: "p-3", studentId: "s-3", subscriptionId: "s-3", planId: "monthly", verifiedAt: t0 + 10_000 });

    // 2. Before 14 days: nothing released
    const earlyRun = await runScheduledCommissionRelease(db, { now: t0 + COMMISSION_HOLD_MS - 1, batchSize: 2 });
    assert.equal(earlyRun.releasedCount, 0);

    // 1 & 4. At exact 14 days for p-1 and p-2 (batchSize=1 tests bounded batch)
    const batch1 = await runScheduledCommissionRelease(db, { now: t0 + COMMISSION_HOLD_MS, batchSize: 1 });
    assert.equal(batch1.status, "completed");
    assert.equal(batch1.processedCount, 1);
    assert.equal(batch1.releasedCount, 1);

    // Worker scheduled() handler releases remaining mature item (p-2)
    await worker.scheduled({ scheduledTime: t0 + COMMISSION_HOLD_MS, cron: "0 * * * *" }, { DB: db } as never);
    assert.equal(store.teacher_partners[0].available_balance, 35000);
    assert.equal(store.teacher_partners[0].pending_balance, 5000);

    // 3. Duplicate scheduled execution is idempotent
    const dupRun = await runScheduledCommissionRelease(db, { now: t0 + COMMISSION_HOLD_MS, batchSize: 100 });
    assert.equal(dupRun.releasedCount, 0);
    assert.equal(store.teacher_partners[0].available_balance, 35000);

    // 5. Partial failure isolation
    const failTargetId = store.commission_ledger.find((c) => c.payment_id === "p-3")!.id;
    const partialMock = createPatch002MockD1({ failCommissionId: failTargetId });
    partialMock.store.teacher_partners.push({ ...store.teacher_partners[0] });
    partialMock.store.commission_ledger.push(
      { ...store.commission_ledger[2], status: "pending" }, // will fail
      { ...store.commission_ledger[1], id: "comm_ok_2", payment_id: "p-ok", status: "pending", available_at: t0 + COMMISSION_HOLD_MS }
    );
    const partialRes = await runScheduledCommissionRelease(partialMock.db, { now: t0 + COMMISSION_HOLD_MS + 20_000, batchSize: 10 });
    assert.equal(partialRes.status, "partial_failure");
    assert.equal(partialRes.releasedCount, 1);
    assert.equal(partialRes.errorCount, 1);
  });

  test("7-15. Payout reservation, concurrency, state machine, authorization, immutability & audit integrity", async () => {
    const { db, store } = createPatch002MockD1();
    const t0 = 1_700_000_000_000;

    const tp = await registerTeacherPartner(db, { userId: "t-pay", displayName: "Payout Teacher", now: t0 });
    assert.equal(tp.ok, true);
    if (!tp.ok) return;
    await adminManageTeacherPartner(db, { teacherId: tp.partner.id, action: "approve", adminEmail: "addmin.official.idg@gmail.com", now: t0 });
    await attributeStudentToTeacher(db, { studentId: "s-pay", referralCode: tp.partner.referral_code, now: t0 });
    await processVerifiedPaymentCommission(db, { paymentId: "p-pay-1", studentId: "s-pay", subscriptionId: "s-pay", planId: "yearly", verifiedAt: t0 });
    await releaseMatureCommissions(db, t0 + COMMISSION_HOLD_MS);

    // 7. Minimum payout threshold
    const belowMin = await requestTeacherPayout(db, { userId: "t-pay", amount: MIN_PAYOUT_IQD - 5000, now: t0 + COMMISSION_HOLD_MS });
    assert.equal(belowMin.ok, false);
    if (!belowMin.ok) assert.equal(belowMin.code, "BELOW_MINIMUM_PAYOUT");

    // 8-9. Reservation + concurrent payout prevention
    const req1 = await requestTeacherPayout(db, { userId: "t-pay", amount: 30000, now: t0 + COMMISSION_HOLD_MS });
    assert.equal(req1.ok, true);
    if (!req1.ok) return;
    assert.equal(store.teacher_partners[0].available_balance, 0);
    assert.equal(store.teacher_partners[0].reserved_balance, 30000);
    assert.equal(store.commission_ledger[0].payout_id, req1.payout.id);

    const req2 = await requestTeacherPayout(db, { userId: "t-pay", amount: 30000, now: t0 + COMMISSION_HOLD_MS });
    assert.equal(req2.ok, false);
    if (!req2.ok) assert.equal(req2.code, "INSUFFICIENT_PAYABLE_BALANCE");

    // 11. Rejection from requested releases reserved commissions back to available
    const rej1 = await adminProcessPayout(db, {
      payoutId: req1.payout.id,
      action: "reject",
      adminId: "admin-1",
      adminEmail: "addmin.official.idg@gmail.com",
      notes: "Test reject",
      now: t0 + COMMISSION_HOLD_MS + 1000,
    });
    assert.equal(rej1.ok, true);
    assert.equal(store.teacher_partners[0].available_balance, 30000);
    assert.equal(store.teacher_partners[0].reserved_balance, 0);
    assert.equal(store.commission_ledger[0].payout_id, null);

    // Re-request and test state machine + authorization
    const req3 = await requestTeacherPayout(db, { userId: "t-pay", amount: 30000, now: t0 + COMMISSION_HOLD_MS + 2000 });
    assert.equal(req3.ok, true);
    if (!req3.ok) return;

    // 13. Direct requested -> paid blocked
    const directPaid = await adminProcessPayout(db, {
      payoutId: req3.payout.id,
      action: "paid",
      adminId: "admin-1",
      adminEmail: "addmin.official.idg@gmail.com",
      transactionReference: "TX-DIRECT",
    });
    assert.equal(directPaid.ok, false);
    if (!directPaid.ok) assert.equal(directPaid.code, "INVALID_STATE_TRANSITION");

    // 12-13. Non-admin authorization via worker
    const teacherJwt = makeJwt("t-pay", "teacher@example.com");
    const adminJwt = makeJwt("admin-1", "addmin.official.idg@gmail.com", "admin");
    const env = {
      DB: db,
      ALLOWED_ORIGINS: "https://zana.idggov.tech",
      FIREBASE_PROJECT_ID: "gen-lang-client-0009572581",
      ADMIN_EMAILS: "addmin.official.idg@gmail.com",
    } as never;

    const unauthApprove = await worker.fetch(
      new Request("https://zana.idggov.tech/api/admin/payouts/action", {
        method: "POST",
        headers: { Authorization: `Bearer ${teacherJwt}`, "Content-Type": "application/json" },
        body: JSON.stringify({ payoutId: req3.payout.id, action: "approve" }),
      }),
      env
    );
    assert.equal(unauthApprove.status, 403);

    // Admin approves -> marks paid
    const authApprove = await worker.fetch(
      new Request("https://zana.idggov.tech/api/admin/payouts/action", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminJwt}`, "Content-Type": "application/json" },
        body: JSON.stringify({ payoutId: req3.payout.id, action: "approve" }),
      }),
      env
    );
    assert.equal(authApprove.status, 200);

    const authPaid = await worker.fetch(
      new Request("https://zana.idggov.tech/api/admin/payouts/action", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminJwt}`, "Content-Type": "application/json" },
        body: JSON.stringify({ payoutId: req3.payout.id, action: "paid", transactionReference: "FP-9988" }),
      }),
      env
    );
    assert.equal(authPaid.status, 200);
    assert.equal(store.teacher_partners[0].paid_balance, 30000);
    assert.equal(store.teacher_partners[0].reserved_balance, 0);

    // 10 & 14. Paid payout immutability & double payout prevention
    const mutatePaid = await adminProcessPayout(db, {
      payoutId: req3.payout.id,
      action: "reject",
      adminId: "admin-1",
      adminEmail: "addmin.official.idg@gmail.com",
    });
    assert.equal(mutatePaid.ok, false);
    if (!mutatePaid.ok) assert.equal(mutatePaid.code, "PAID_PAYOUT_IMMUTABLE");

    // 15. Audit log integrity
    const overview = await getAdminPartnershipOverview(db);
    const eventTypes = overview.auditLogs.map((a) => a.event_type);
    assert.ok(eventTypes.includes("commission_released"));
    assert.ok(eventTypes.includes("payout_requested"));
    assert.ok(eventTypes.includes("payout_rejected"));
    assert.ok(eventTypes.includes("payout_approved"));
    assert.ok(eventTypes.includes("payout_paid"));
  });

  test("16-18. Refund after commission release, after payout reservation, and after payout execution", async () => {
    const { db, store } = createPatch002MockD1();
    const t0 = 1_700_000_000_000;

    const tp = await registerTeacherPartner(db, { userId: "t-ref", displayName: "Refund Teacher", now: t0 });
    assert.equal(tp.ok, true);
    if (!tp.ok) return;
    await adminManageTeacherPartner(db, { teacherId: tp.partner.id, action: "approve", adminEmail: "addmin.official.idg@gmail.com", now: t0 });

    await attributeStudentToTeacher(db, { studentId: "s-r1", referralCode: tp.partner.referral_code, now: t0 });
    await attributeStudentToTeacher(db, { studentId: "s-r2", referralCode: tp.partner.referral_code, now: t0 });
    await attributeStudentToTeacher(db, { studentId: "s-r3", referralCode: tp.partner.referral_code, now: t0 });

    await processVerifiedPaymentCommission(db, { paymentId: "pay-r1", studentId: "s-r1", subscriptionId: "s-r1", planId: "yearly", verifiedAt: t0 });
    await processVerifiedPaymentCommission(db, { paymentId: "pay-r2", studentId: "s-r2", subscriptionId: "s-r2", planId: "yearly", verifiedAt: t0 });
    await processVerifiedPaymentCommission(db, { paymentId: "pay-r3", studentId: "s-r3", subscriptionId: "s-r3", planId: "yearly", verifiedAt: t0 });
    await releaseMatureCommissions(db, t0 + COMMISSION_HOLD_MS);

    // 16. Refund after commission release (unreserved payable)
    const rev1 = await reverseCommissionForPayment(db, { paymentId: "pay-r1", reason: "Refund 1", now: t0 + COMMISSION_HOLD_MS + 100 });
    assert.equal(rev1.ok, true);
    assert.equal(store.teacher_partners[0].available_balance, 60000);

    // 17. Refund after payout reservation (pay-r2 and pay-r3 reserved in a 60,000 IQD payout)
    const payoutRes = await requestTeacherPayout(db, { userId: "t-ref", amount: 60000, now: t0 + COMMISSION_HOLD_MS + 200 });
    assert.equal(payoutRes.ok, true);
    if (!payoutRes.ok) return;
    assert.equal(store.teacher_partners[0].reserved_balance, 60000);

    const rev2 = await reverseCommissionForPayment(db, { paymentId: "pay-r2", reason: "Refund 2", now: t0 + COMMISSION_HOLD_MS + 300 });
    assert.equal(rev2.ok, true);
    // Unexecuted payout auto-rejected and sibling pay-r3 released back to available_balance (30,000 IQD)
    const rejectedPayout = store.teacher_payouts.find((p) => p.id === payoutRes.payout.id);
    assert.equal(rejectedPayout?.status, "rejected");
    assert.equal(store.teacher_partners[0].reserved_balance, 0);
    assert.equal(store.teacher_partners[0].available_balance, 30000);

    // 18. Refund after payout execution (pay-r3 is approved & paid, then refund attempted -> blocked & audited)
    const payout2 = await requestTeacherPayout(db, { userId: "t-ref", amount: 30000, now: t0 + COMMISSION_HOLD_MS + 400 });
    assert.equal(payout2.ok, true);
    if (!payout2.ok) return;
    await adminProcessPayout(db, { payoutId: payout2.payout.id, action: "approve", adminId: "admin-1", adminEmail: "addmin.official.idg@gmail.com" });
    await adminProcessPayout(db, {
      payoutId: payout2.payout.id,
      action: "paid",
      adminId: "admin-1",
      adminEmail: "addmin.official.idg@gmail.com",
      transactionReference: "FP-FINAL",
    });

    const rev3 = await reverseCommissionForPayment(db, { paymentId: "pay-r3", reason: "Late refund" });
    assert.equal(rev3.ok, false);
    if (!rev3.ok) assert.equal(rev3.code, "ALREADY_PAID");
    assert.ok(store.partnership_audit_log.some((a) => a.event_type === "commission_reversal_blocked"));
  });
});
