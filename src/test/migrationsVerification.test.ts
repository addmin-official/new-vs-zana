import test, { describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function hasSqlite3(): boolean {
  try {
    execFileSync("sqlite3", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

describe("PATCH 006 — Real SQLite D1 Migration & Trigger Verification (0001-0012)", () => {
  test("Applies all 13 migrations sequentially and enforces constraints & immutability triggers", { skip: !hasSqlite3() }, () => {
    const tmpDb = path.join(os.tmpdir(), `zana_mig_verify_${Date.now()}_${Math.random().toString(36).slice(2)}.sqlite`);
    const migrationsDir = path.resolve("migrations");
    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    assert.ok(files.includes("0011_teacher_partnership_and_revenue_sharing.sql"));
    assert.ok(files.includes("0012_commission_automation_and_payout_audit.sql"));

    try {
      for (const file of files) {
        const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
        execFileSync("sqlite3", [tmpDb], { input: sql, stdio: ["pipe", "pipe", "pipe"] });
      }

      // Seed two approved teachers & one attributed student
      execFileSync(
        "sqlite3",
        [tmpDb],
        {
          input: `
            PRAGMA foreign_keys = ON;
            INSERT INTO teacher_partners (id, user_id, display_name, referral_code, referral_link, status, created_at, updated_at)
            VALUES ('tp1', 'u_t1', 'Teacher 1', 'CODE-1', 'https://zana.idggov.tech/r/CODE-1', 'approved', 1000, 1000),
                   ('tp2', 'u_t2', 'Teacher 2', 'CODE-2', 'https://zana.idggov.tech/r/CODE-2', 'approved', 1000, 1000);
            INSERT INTO student_attributions (id, student_id, teacher_id, referral_code, attributed_at, attribution_status, source, created_at)
            VALUES ('sa1', 'u_s1', 'tp1', 'CODE-1', 1000, 'active', 'link', 1000);
            INSERT INTO commission_ledger (id, teacher_id, student_id, subscription_id, payment_id, plan_type, gross_amount, teacher_commission, platform_revenue, status, available_at, created_at, updated_at)
            VALUES ('cl1', 'tp1', 'u_s1', 'u_s1', 'pay_1', 'annual', 95000, 30000, 65000, 'payable', 1000, 1000, 1000);
            INSERT INTO teacher_payouts (id, teacher_id, amount, status, accounting_month, transaction_reference, requested_at, paid_at, updated_at)
            VALUES ('po_paid', 'tp1', 30000, 'paid', '2026-11', 'TX-1', 1000, 2000, 2000);
            INSERT INTO partnership_audit_log (id, event_type, actor_role, created_at)
            VALUES ('aud1', 'payout_paid', 'admin', 1000);
          `,
          stdio: ["pipe", "pipe", "pipe"],
        }
      );

      const expectFail = (sql: string, expectedFragment: RegExp) => {
        let stderr = "";
        let failed = false;
        try {
          execFileSync("sqlite3", [tmpDb], { input: `PRAGMA foreign_keys = ON;\n${sql}`, stdio: ["pipe", "pipe", "pipe"] });
        } catch (err: unknown) {
          failed = true;
          stderr = String((err as { stderr?: Buffer }).stderr || "");
        }
        assert.equal(failed, true, `Expected SQL to fail: ${sql}`);
        assert.match(stderr, expectedFragment);
      };

      // Duplicate student attribution blocked
      expectFail(
        "INSERT INTO student_attributions (id, student_id, teacher_id, referral_code, attributed_at, attribution_status, source, created_at) VALUES ('sa2', 'u_s1', 'tp2', 'CODE-2', 1000, 'active', 'link', 1000);",
        /UNIQUE constraint failed/
      );

      // Attribution reassignment blocked by trigger
      expectFail(
        "UPDATE student_attributions SET teacher_id = 'tp2' WHERE id = 'sa1';",
        /STUDENT_ATTRIBUTION_IMMUTABLE/
      );

      // Duplicate payment commission blocked
      expectFail(
        "INSERT INTO commission_ledger (id, teacher_id, student_id, subscription_id, payment_id, plan_type, gross_amount, teacher_commission, platform_revenue, status, available_at, created_at, updated_at) VALUES ('cl2', 'tp1', 'u_s1', 'u_s1', 'pay_1', 'annual', 95000, 30000, 65000, 'pending', 1000, 1000, 1000);",
        /UNIQUE constraint failed/
      );

      // Commission amount mutation & delete blocked by triggers
      expectFail("UPDATE commission_ledger SET teacher_commission = 99999 WHERE id = 'cl1';", /COMMISSION_LEDGER_IMMUTABLE/);
      expectFail("DELETE FROM commission_ledger WHERE id = 'cl1';", /COMMISSION_LEDGER_IMMUTABLE/);

      // Payout below 25,000 IQD blocked by CHECK constraint
      expectFail(
        "INSERT INTO teacher_payouts (id, teacher_id, amount, status, accounting_month, requested_at, updated_at) VALUES ('po_low', 'tp1', 20000, 'requested', '2026-11', 1000, 1000);",
        /CHECK constraint failed/
      );

      // Paid payout mutation blocked by trigger
      expectFail("UPDATE teacher_payouts SET status = 'rejected' WHERE id = 'po_paid';", /PAID_PAYOUT_IMMUTABLE/);

      // Audit log update/delete blocked by triggers
      expectFail("UPDATE partnership_audit_log SET event_type = 'tampered' WHERE id = 'aud1';", /PARTNERSHIP_AUDIT_IMMUTABLE/);
      expectFail("DELETE FROM partnership_audit_log WHERE id = 'aud1';", /PARTNERSHIP_AUDIT_IMMUTABLE/);
    } finally {
      if (fs.existsSync(tmpDb)) {
        fs.unlinkSync(tmpDb);
      }
    }
  });
});
