/**
 * Isolated Firestore Security Rules Emulator Test Suite (Phase 3B.1)
 *
 * Runs against local Firebase Firestore Emulator (FIRESTORE_EMULATOR_HOST, default 127.0.0.1:8080)
 * using unsigned emulator JWTs and zero production credentials.
 *
 * Execute via:
 *   npx firebase-tools emulators:exec --only firestore --project zana-rules-test "npm run test:firestore-rules"
 */

import assert from "node:assert/strict";

const EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
const PROJECT_ID = process.env.GCLOUD_PROJECT || "zana-rules-test";
const BASE_URL = `http://${EMULATOR_HOST}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

function base64Url(obj) {
  return Buffer.from(JSON.stringify(obj)).toString("base64url");
}

function makeEmulatorToken({ uid, email, role }) {
  const header = base64Url({ alg: "none", typ: "JWT" });
  const now = Math.floor(Date.now() / 1000);
  const payload = base64Url({
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    auth_time: now,
    user_id: uid,
    sub: uid,
    iat: now,
    exp: now + 3600,
    ...(email ? { email, email_verified: true } : {}),
    ...(role ? { role } : {}),
  });
  return `${header}.${payload}.`;
}

const STUDENT_1_TOKEN = makeEmulatorToken({ uid: "student-1", email: "student1@example.com" });
const STUDENT_2_TOKEN = makeEmulatorToken({ uid: "student-2", email: "student2@example.com" });
const ADMIN_TOKEN = makeEmulatorToken({
  uid: "admin-1",
  email: "addmin.official.idg@gmail.com",
  role: "admin",
});
// Admin-role claim with non-allowlisted email must NOT pass isAdmin()
const FAKE_ADMIN_TOKEN = makeEmulatorToken({
  uid: "fake-admin",
  email: "attacker@example.com",
  role: "admin",
});

async function clearFirestore() {
  const res = await fetch(
    `http://${EMULATOR_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`,
    { method: "DELETE" }
  );
  assert.equal(res.status, 200, `Failed to clear emulator DB: ${res.status}`);
}

async function seedDoc(path, fields) {
  const res = await fetch(`${BASE_URL}/${path}`, {
    method: "PATCH",
    headers: {
      Authorization: "Bearer owner",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ fields }),
  });
  assert.equal(res.status, 200, `Failed to seed ${path}: ${res.status} ${await res.text()}`);
}

async function requestDoc(method, path, token = null, fields = null, updateMask = null) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (fields !== null) headers["Content-Type"] = "application/json";

  let url = `${BASE_URL}/${path}`;
  if (updateMask && updateMask.length > 0) {
    const params = updateMask.map((f) => `updateMask.fieldPaths=${encodeURIComponent(f)}`).join("&");
    url += `?${params}`;
  }

  return fetch(url, {
    method,
    headers,
    body: fields !== null ? JSON.stringify({ fields }) : undefined,
  });
}

async function createDoc(collectionPath, docId, token, fields) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(`${BASE_URL}/${collectionPath}?documentId=${encodeURIComponent(docId)}`, {
    method: "POST",
    headers,
    body: JSON.stringify({ fields }),
  });
}

function str(v) {
  return { stringValue: v };
}
function bool(v) {
  return { booleanValue: v };
}
function ts(iso) {
  return { timestampValue: iso };
}

async function runTests() {
  let passed = 0;
  async function runCase(name, fn) {
    await clearFirestore();
    await fn();
    passed += 1;
    console.log(`✔ ${name}`);
  }

  // 1. Unauthenticated users cannot read or modify protected user documents
  await runCase("1. Unauthenticated users cannot read or modify /users/{userId}", async () => {
    await seedDoc("users/student-1", { uid: str("student-1"), role: str("student"), name: str("Ali") });
    const getRes = await requestDoc("GET", "users/student-1");
    assert.equal(getRes.status, 403);
    const patchRes = await requestDoc("PATCH", "users/student-1", null, { name: str("Hacked") }, ["name"]);
    assert.equal(patchRes.status, 403);
    const delRes = await requestDoc("DELETE", "users/student-1");
    assert.equal(delRes.status, 403);
  });

  // 2. Students can access their own permitted records
  await runCase("2. Students can read their own /users/{uid} and write /users/{uid}/mastery/{subject}", async () => {
    await seedDoc("users/student-1", { uid: str("student-1"), role: str("student"), name: str("Zana") });
    const readOwn = await requestDoc("GET", "users/student-1", STUDENT_1_TOKEN);
    assert.equal(readOwn.status, 200);

    const writeMastery = await requestDoc(
      "PATCH",
      "users/student-1/mastery/chemistry",
      STUDENT_1_TOKEN,
      { score: { integerValue: "85" } },
      ["score"]
    );
    assert.equal(writeMastery.status, 200);
  });

  // 3. Students cannot access another student's private records
  await runCase("3. Students cannot read or modify another student's /users/{otherId}", async () => {
    await seedDoc("users/student-2", { uid: str("student-2"), role: str("student"), name: str("Sara") });
    const readOther = await requestDoc("GET", "users/student-2", STUDENT_1_TOKEN);
    assert.equal(readOther.status, 403);

    const writeOther = await requestDoc(
      "PATCH",
      "users/student-2",
      STUDENT_1_TOKEN,
      { name: str("Tampered") },
      ["name"]
    );
    assert.equal(writeOther.status, 403);

    const readOtherMastery = await requestDoc("GET", "users/student-2/mastery/physics", STUDENT_1_TOKEN);
    assert.equal(readOtherMastery.status, 403);
  });

  // 4. Students cannot assign themselves admin privileges
  await runCase("4. Students cannot assign themselves admin privileges on create or update", async () => {
    const createAdminRole = await createDoc("users", "student-1", STUDENT_1_TOKEN, {
      uid: str("student-1"),
      role: str("admin"),
    });
    assert.equal(createAdminRole.status, 403);

    const createAdminFlag = await createDoc("users", "student-1", STUDENT_1_TOKEN, {
      uid: str("student-1"),
      role: str("student"),
      isAdmin: bool(true),
    });
    assert.equal(createAdminFlag.status, 403);

    await seedDoc("users/student-1", { uid: str("student-1"), role: str("student") });
    const escalateRole = await requestDoc(
      "PATCH",
      "users/student-1",
      STUDENT_1_TOKEN,
      { role: str("admin") },
      ["role"]
    );
    assert.equal(escalateRole.status, 403);
  });

  // 5. Students cannot modify protected privilege fields
  await runCase("5. Students cannot modify subscriptionStatus to subscribed or set admin/permissions", async () => {
    await seedDoc("users/student-1", { uid: str("student-1"), role: str("student") });

    const setSubscribed = await requestDoc(
      "PATCH",
      "users/student-1",
      STUDENT_1_TOKEN,
      { subscriptionStatus: str("subscribed") },
      ["subscriptionStatus"]
    );
    assert.equal(setSubscribed.status, 403);

    const setPermissions = await requestDoc(
      "PATCH",
      "users/student-1",
      STUDENT_1_TOKEN,
      { permissions: { arrayValue: { values: [str("*")] } } },
      ["permissions"]
    );
    assert.equal(setPermissions.status, 403);

    const fakeAdminUpdate = await requestDoc(
      "PATCH",
      "users/student-1",
      FAKE_ADMIN_TOKEN,
      { subscriptionStatus: str("subscribed") },
      ["subscriptionStatus"]
    );
    assert.equal(fakeAdminUpdate.status, 403);
  });

  // 6. Students cannot delete their own user documents
  await runCase("6. Students cannot delete their own /users/{uid} document", async () => {
    await seedDoc("users/student-1", { uid: str("student-1"), role: str("student") });
    const delOwn = await requestDoc("DELETE", "users/student-1", STUDENT_1_TOKEN);
    assert.equal(delOwn.status, 403);
  });

  // 7. Valid profile updates remain functional
  await runCase("7. Valid student profile updates succeed", async () => {
    await seedDoc("users/student-1", { uid: str("student-1"), role: str("student"), name: str("Old") });
    const updateProfile = await requestDoc(
      "PATCH",
      "users/student-1",
      STUDENT_1_TOKEN,
      {
        name: str("New Name"),
        school: str("Hawler High"),
        grade: str("12"),
        onboardingCompleted: bool(true),
      },
      ["name", "school", "grade", "onboardingCompleted"]
    );
    assert.equal(updateProfile.status, 200);
  });

  // 8. Trial initialization works correctly and is set-once
  await runCase("8. Trial initialization succeeds once and trial timestamps are immutable once set", async () => {
    await seedDoc("users/student-1", { uid: str("student-1"), role: str("student") });

    const initTrial = await requestDoc(
      "PATCH",
      "users/student-1",
      STUDENT_1_TOKEN,
      {
        subscriptionStatus: str("trial_active"),
        trialStartedAt: ts("2026-12-01T00:00:00.000Z"),
        trialExpiresAt: ts("2026-12-08T00:00:00.000Z"),
      },
      ["subscriptionStatus", "trialStartedAt", "trialExpiresAt"]
    );
    assert.equal(initTrial.status, 200);

    // Extending trialExpiresAt after initialization must be denied
    const extendTrial = await requestDoc(
      "PATCH",
      "users/student-1",
      STUDENT_1_TOKEN,
      {
        trialExpiresAt: ts("2099-01-01T00:00:00.000Z"),
      },
      ["trialExpiresAt"]
    );
    assert.equal(extendTrial.status, 403);
  });

  // 9. Trial expiration transitions work correctly
  await runCase("9. Trial expiration transition trial_active -> trial_expired succeeds; -> subscribed fails", async () => {
    await seedDoc("users/student-1", {
      uid: str("student-1"),
      role: str("student"),
      subscriptionStatus: str("trial_active"),
      trialStartedAt: ts("2026-11-20T00:00:00.000Z"),
      trialExpiresAt: ts("2026-11-27T00:00:00.000Z"),
    });

    const forgeSubscribed = await requestDoc(
      "PATCH",
      "users/student-1",
      STUDENT_1_TOKEN,
      { subscriptionStatus: str("subscribed") },
      ["subscriptionStatus"]
    );
    assert.equal(forgeSubscribed.status, 403);

    const expireTrial = await requestDoc(
      "PATCH",
      "users/student-1",
      STUDENT_1_TOKEN,
      { subscriptionStatus: str("trial_expired") },
      ["subscriptionStatus"]
    );
    assert.equal(expireTrial.status, 200);
  });

  // 10. Authorized administrators retain their intended permissions
  await runCase("10. Authorized admin retains read, privilege update, and delete permissions", async () => {
    await seedDoc("users/student-2", { uid: str("student-2"), role: str("student"), subscriptionStatus: str("trial_active") });

    const adminRead = await requestDoc("GET", "users/student-2", ADMIN_TOKEN);
    assert.equal(adminRead.status, 200);

    const adminActivate = await requestDoc(
      "PATCH",
      "users/student-2",
      ADMIN_TOKEN,
      { subscriptionStatus: str("subscribed") },
      ["subscriptionStatus"]
    );
    assert.equal(adminActivate.status, 200);

    const adminDelete = await requestDoc("DELETE", "users/student-2", ADMIN_TOKEN);
    assert.equal(adminDelete.status, 200);
  });

  // 11. teacher_partners: owner teacher & admin read; admin-only writes
  await runCase("11. teacher_partners allows owner/admin read and restricts writes to admin", async () => {
    await seedDoc("teacher_partners/partner-1", {
      userId: str("teacher-1"),
      status: str("active"),
      updatedAt: ts("2026-01-01T00:00:00Z"),
    });

    const teacherToken = makeEmulatorToken({ uid: "teacher-1", email: "teacher1@example.com", role: "teacher" });

    assert.equal((await requestDoc("GET", "teacher_partners/partner-1", teacherToken)).status, 200);
    assert.equal((await requestDoc("GET", "teacher_partners/partner-1", STUDENT_1_TOKEN)).status, 403);
    assert.equal((await requestDoc("GET", "teacher_partners/partner-1", null)).status, 403);
    assert.equal(
      (await requestDoc("PATCH", "teacher_partners/partner-1", teacherToken, { status: str("suspended") }, ["status"])).status,
      403
    );
    assert.equal((await createDoc("teacher_partners", "partner-2", teacherToken, { userId: str("teacher-1") })).status, 403);
    assert.equal((await createDoc("teacher_partners", "partner-2", FAKE_ADMIN_TOKEN, { userId: str("teacher-1") })).status, 403);

    assert.equal((await requestDoc("GET", "teacher_partners/partner-1", ADMIN_TOKEN)).status, 200);
    assert.equal(
      (await createDoc("teacher_partners", "partner-2", ADMIN_TOKEN, { userId: str("teacher-2"), status: str("active") })).status,
      200
    );
    assert.equal(
      (await requestDoc("PATCH", "teacher_partners/partner-1", ADMIN_TOKEN, { status: str("paused") }, ["status"])).status,
      200
    );
    assert.equal((await requestDoc("DELETE", "teacher_partners/partner-2", ADMIN_TOKEN)).status, 200);
  });

  // 12. student_attributions: owner student & admin read; admin-only writes
  await runCase("12. student_attributions allows owner/admin read and restricts writes to admin", async () => {
    await seedDoc("student_attributions/student-1", {
      studentId: str("student-1"),
      teacherUserId: str("teacher-1"),
      createdAt: ts("2026-01-01T00:00:00Z"),
    });

    assert.equal((await requestDoc("GET", "student_attributions/student-1", STUDENT_1_TOKEN)).status, 200);
    assert.equal((await requestDoc("GET", "student_attributions/student-1", STUDENT_2_TOKEN)).status, 403);
    assert.equal((await requestDoc("GET", "student_attributions/student-1", null)).status, 403);
    assert.equal(
      (await requestDoc("PATCH", "student_attributions/student-1", STUDENT_1_TOKEN, { teacherUserId: str("teacher-2") }, ["teacherUserId"])).status,
      403
    );
    assert.equal((await createDoc("student_attributions", "student-2", STUDENT_2_TOKEN, { studentId: str("student-2") })).status, 403);
    assert.equal((await createDoc("student_attributions", "student-2", FAKE_ADMIN_TOKEN, { studentId: str("student-2") })).status, 403);

    assert.equal((await requestDoc("GET", "student_attributions/student-1", ADMIN_TOKEN)).status, 200);
    assert.equal(
      (await createDoc("student_attributions", "student-2", ADMIN_TOKEN, { studentId: str("student-2"), teacherUserId: str("teacher-1") })).status,
      200
    );
    assert.equal(
      (await requestDoc("PATCH", "student_attributions/student-1", ADMIN_TOKEN, { teacherUserId: str("teacher-2") }, ["teacherUserId"])).status,
      200
    );
    assert.equal((await requestDoc("DELETE", "student_attributions/student-2", ADMIN_TOKEN)).status, 200);
  });

  // 13. commission_ledger: owning teacher & admin read; all client writes denied
  await runCase("13. commission_ledger allows owning teacher/admin read and denies all client writes", async () => {
    await seedDoc("commission_ledger/entry-1", {
      teacherUserId: str("teacher-1"),
      status: str("pending"),
      createdAt: ts("2026-01-01T00:00:00Z"),
    });

    const teacherToken = makeEmulatorToken({ uid: "teacher-1", email: "teacher1@example.com", role: "teacher" });
    const otherTeacherToken = makeEmulatorToken({ uid: "teacher-2", email: "teacher2@example.com", role: "teacher" });

    assert.equal((await requestDoc("GET", "commission_ledger/entry-1", teacherToken)).status, 200);
    assert.equal((await requestDoc("GET", "commission_ledger/entry-1", otherTeacherToken)).status, 403);
    assert.equal((await requestDoc("GET", "commission_ledger/entry-1", null)).status, 403);
    assert.equal(
      (await requestDoc("PATCH", "commission_ledger/entry-1", teacherToken, { status: str("released") }, ["status"])).status,
      403
    );
    assert.equal((await createDoc("commission_ledger", "entry-2", teacherToken, { teacherUserId: str("teacher-1") })).status, 403);

    assert.equal((await requestDoc("GET", "commission_ledger/entry-1", ADMIN_TOKEN)).status, 200);
    assert.equal(
      (await createDoc("commission_ledger", "entry-2", ADMIN_TOKEN, { teacherUserId: str("teacher-1"), status: str("released") })).status,
      403
    );
    assert.equal(
      (await requestDoc("PATCH", "commission_ledger/entry-1", ADMIN_TOKEN, { status: str("released") }, ["status"])).status,
      403
    );
    assert.equal((await requestDoc("DELETE", "commission_ledger/entry-1", ADMIN_TOKEN)).status, 403);
  });

  // 14. teacher_payouts: owning teacher & admin read; admin-only writes
  await runCase("14. teacher_payouts allows owning teacher/admin read and restricts writes to admin", async () => {
    await seedDoc("teacher_payouts/payout-1", {
      teacherUserId: str("teacher-1"),
      status: str("requested"),
      createdAt: ts("2026-01-01T00:00:00Z"),
    });

    const teacherToken = makeEmulatorToken({ uid: "teacher-1", email: "teacher1@example.com", role: "teacher" });
    const otherTeacherToken = makeEmulatorToken({ uid: "teacher-2", email: "teacher2@example.com", role: "teacher" });

    assert.equal((await requestDoc("GET", "teacher_payouts/payout-1", teacherToken)).status, 200);
    assert.equal((await requestDoc("GET", "teacher_payouts/payout-1", otherTeacherToken)).status, 403);
    assert.equal((await requestDoc("GET", "teacher_payouts/payout-1", null)).status, 403);
    assert.equal(
      (await requestDoc("PATCH", "teacher_payouts/payout-1", teacherToken, { status: str("paid") }, ["status"])).status,
      403
    );
    assert.equal((await createDoc("teacher_payouts", "payout-2", teacherToken, { teacherUserId: str("teacher-1") })).status, 403);
    assert.equal((await createDoc("teacher_payouts", "payout-2", FAKE_ADMIN_TOKEN, { teacherUserId: str("teacher-1") })).status, 403);

    assert.equal((await requestDoc("GET", "teacher_payouts/payout-1", ADMIN_TOKEN)).status, 200);
    assert.equal(
      (await createDoc("teacher_payouts", "payout-2", ADMIN_TOKEN, { teacherUserId: str("teacher-2"), status: str("requested") })).status,
      200
    );
    assert.equal(
      (await requestDoc("PATCH", "teacher_payouts/payout-1", ADMIN_TOKEN, { status: str("paid") }, ["status"])).status,
      200
    );
    assert.equal((await requestDoc("DELETE", "teacher_payouts/payout-2", ADMIN_TOKEN)).status, 200);
  });

  console.log(`\nFirestore Rules Emulator Suite: ${passed}/14 checks passed.`);
}

runTests().catch((err) => {
  console.error("Firestore Rules Emulator test failed:", err);
  process.exit(1);
});
