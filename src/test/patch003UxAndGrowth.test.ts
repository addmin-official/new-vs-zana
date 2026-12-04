import test, { describe } from "node:test";
import assert from "node:assert/strict";

process.env.NODE_ENV = "test";
process.env.ALLOW_TEST_AUTH_MOCK = "true";

import { generateQrMatrix, generateQrSvgString } from "../utils/qrCode.ts";
import { extractReferralCodeFromUrl } from "../utils/referralStorage.ts";
import {
  filterPartnersList,
  normalizeIraqWhatsAppNumber,
  buildTeacherInviteUrl,
  buildTeacherInviteMessage,
} from "../components/admin/AdminPartnersTab.tsx";
import { formatIqdAmount } from "../pages/TeacherPartnerDashboard.tsx";
import { maskPhoneNumber } from "../server/partnership/revenueRules.ts";
import type { PartnerProfile } from "../services/partnershipService.ts";

describe("ZANA PATCH 003 — Teacher Experience & Partnership Growth", () => {
  test("1. QR code matrix and SVG rendering produce valid crisp SVG for referral URLs", () => {
    const url = "https://zana.idggov.tech/r/ZANA-7K9M2";
    const matrix = generateQrMatrix(url);
    assert.ok(matrix.length >= 21, "QR matrix must be at least Version 1 (21x21)");
    assert.equal(matrix.length, matrix[0].length, "QR matrix must be square");

    const svg = generateQrSvgString(url, 176);
    assert.ok(svg.startsWith("<svg "), "Must render valid SVG root");
    assert.ok(svg.includes('width="176"') && svg.includes('height="176"'));
    assert.ok(svg.includes("<path d="), "Must contain module path");
  });

  test("2. Referral URL extraction supports /r/:code and ?ref=CODE case-insensitively", () => {
    assert.equal(extractReferralCodeFromUrl("/r/zana-12ab", ""), "ZANA-12AB");
    assert.equal(extractReferralCodeFromUrl("/register", "?ref=mam_99x"), "MAM_99X");
    assert.equal(extractReferralCodeFromUrl("/home", ""), null);
    assert.equal(extractReferralCodeFromUrl("/r/x", ""), null); // too short
  });

  test("3. Admin partner search and status filtering works across name, code, school, and status", () => {
    const partners: PartnerProfile[] = [
      {
        id: "tp_1",
        user_id: "u_1",
        display_name: "م. کاروان ئەحمەد",
        school_name: "ئامادەیی کوردستان",
        referral_code: "KARW-11111",
        referral_link: "https://zana.idggov.tech/r/KARW-11111",
        status: "approved",
        total_students: 12,
        active_students: 8,
        total_commission: 60000,
        available_balance: 30000,
        reserved_balance: 0,
        pending_balance: 5000,
        paid_balance: 25000,
        created_at: 1700000000000,
      },
      {
        id: "tp_2",
        user_id: "u_2",
        display_name: "م. سارا جەلال",
        school_name: "پەیمانگەی ڕوناکی",
        referral_code: "SARA-22222",
        referral_link: "https://zana.idggov.tech/r/SARA-22222",
        status: "pending",
        total_students: 0,
        active_students: 0,
        total_commission: 0,
        available_balance: 0,
        reserved_balance: 0,
        pending_balance: 0,
        paid_balance: 0,
        created_at: 1700000005000,
      },
      {
        id: "tp_3",
        user_id: "u_3",
        display_name: "م. ئارام حەسەن",
        referral_code: "ARAM-33333",
        referral_link: "https://zana.idggov.tech/r/ARAM-33333",
        status: "rejected",
        rejection_reason: "زانیاری ناتەواو",
        total_students: 0,
        active_students: 0,
        total_commission: 0,
        available_balance: 0,
        reserved_balance: 0,
        pending_balance: 0,
        paid_balance: 0,
        created_at: 1700000010000,
      },
    ];

    assert.equal(filterPartnersList(partners, "", "all").length, 3);
    assert.equal(filterPartnersList(partners, "", "pending").length, 1);
    assert.equal(filterPartnersList(partners, "", "approved").length, 1);
    assert.equal(filterPartnersList(partners, "", "rejected").length, 1);
    assert.equal(filterPartnersList(partners, "sara-22222", "all")[0].id, "tp_2");
    assert.equal(filterPartnersList(partners, "کوردستان", "all")[0].id, "tp_1");
    assert.equal(filterPartnersList(partners, "کوردستان", "pending").length, 0);
  });

  test("4. Consistent IQD formatting and student phone masking preserve privacy", () => {
    assert.equal(formatIqdAmount(25000), "25,000 IQD");
    assert.equal(formatIqdAmount(0), "0 IQD");
    assert.equal(maskPhoneNumber("+9647509876543"), "+964 750 *** 6543");
    assert.ok(!maskPhoneNumber("+9647509876543").includes("9876543"));
  });

  test("Admin WhatsApp teacher invite normalizes Iraqi numbers and builds /partner invite template", () => {
    assert.equal(normalizeIraqWhatsAppNumber("07501234567"), "9647501234567");
    assert.equal(normalizeIraqWhatsAppNumber("+964 770 123 4567"), "9647701234567");
    assert.equal(normalizeIraqWhatsAppNumber("٠٧٥٠١٢٣٤٥٦٧"), "9647501234567");
    assert.equal(normalizeIraqWhatsAppNumber("12345"), null);

    const url = buildTeacherInviteUrl("https://zana-ai.tech", "کاروان");
    assert.ok(url.startsWith("https://zana-ai.tech/partner?invite=1"));
    assert.ok(url.includes("name="));

    const msg = buildTeacherInviteMessage({ teacherName: "کاروان", inviteUrl: url });
    assert.ok(msg.includes("کاروان"));
    assert.ok(msg.includes("5,000 IQD"));
    assert.ok(msg.includes("30,000 IQD"));
    assert.ok(msg.includes("25,000 IQD"));
    assert.ok(msg.includes(url));
  });
});
