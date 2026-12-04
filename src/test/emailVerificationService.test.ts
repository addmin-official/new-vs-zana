import test, { describe } from "node:test";
import assert from "node:assert/strict";
import {
  resolveSafeActionOrigin,
  buildDirectAppVerificationUrl,
  buildVerificationEmailHtml,
  generateFirebaseVerificationLink,
  sendVerificationEmailViaResend,
  handleSendVerificationEmailRequest,
} from "../server/auth/emailVerificationService.ts";
import { isEmailVerificationSatisfied, verifyAuthWorker } from "../server/middleware/authMiddleware.ts";
import type { FirebaseServiceAccount } from "../server/auth/customTokenService.ts";

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

async function createEphemeralServiceAccount(): Promise<FirebaseServiceAccount> {
  const keyPair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"]
  );
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", keyPair.privateKey);
  const b64 = arrayBufferToBase64(pkcs8);
  const pem = `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g)?.join("\n")}\n-----END PRIVATE KEY-----`;
  return {
    client_email: "test-sa@gen-lang-client-0009572581.iam.gserviceaccount.com",
    private_key: pem,
    project_id: "gen-lang-client-0009572581",
  };
}

describe("ZANA Email Verification Service (Identity Toolkit + Resend)", () => {
  test("resolveSafeActionOrigin allows ZANA domains and blocks untrusted origins", () => {
    assert.strictEqual(resolveSafeActionOrigin("https://zana-ai.tech/login"), "https://zana-ai.tech");
    assert.strictEqual(resolveSafeActionOrigin("https://app.zana-ai.tech"), "https://app.zana-ai.tech");
    assert.strictEqual(resolveSafeActionOrigin("http://localhost:3000"), "http://localhost:3000");
    assert.strictEqual(resolveSafeActionOrigin("https://evil.example"), "https://zana-ai.tech");
    assert.strictEqual(resolveSafeActionOrigin("http://zana-ai.tech"), "https://zana-ai.tech");
  });

  test("buildDirectAppVerificationUrl extracts oobCode and targets /auth/action directly", () => {
    const firebaseLink =
      "https://gen-lang-client-0009572581.firebaseapp.com/__/auth/action?mode=verifyEmail&oobCode=ABC_123_OOB&apiKey=KEY123&lang=en";
    const directUrl = buildDirectAppVerificationUrl(firebaseLink, "https://zana-ai.tech");
    assert.strictEqual(directUrl, "https://zana-ai.tech/auth/action?mode=verifyEmail&oobCode=ABC_123_OOB");
    assert.strictEqual(directUrl.includes("firebaseapp.com"), false);
  });

  test("buildVerificationEmailHtml escapes displayName and embeds verification link", () => {
    const html = buildVerificationEmailHtml({
      verificationUrl: "https://zana-ai.tech/auth/action?mode=verifyEmail&oobCode=XYZ",
      displayName: "<script>alert(1)</script>",
    });
    assert.strictEqual(html.includes("<script>"), false);
    assert.strictEqual(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"), true);
    assert.strictEqual(
      html.includes("https://zana-ai.tech/auth/action?mode=verifyEmail&amp;oobCode=XYZ"),
      true
    );
  });

  test("generateFirebaseVerificationLink calls Identity Toolkit with returnOobLink: true", async () => {
    const sa = await createEphemeralServiceAccount();
    const calls: Array<{ url: string; body?: string }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      calls.push({ url, body: typeof init?.body === "string" ? init.body : undefined });

      if (url === "https://oauth2.googleapis.com/token") {
        return new Response(JSON.stringify({ access_token: "mock-oauth-token" }), { status: 200 });
      }
      if (url.includes("accounts:sendOobCode")) {
        return new Response(
          JSON.stringify({
            oobLink:
              "https://gen-lang-client-0009572581.firebaseapp.com/__/auth/action?mode=verifyEmail&oobCode=REAL_OOB_999&apiKey=K",
          }),
          { status: 200 }
        );
      }
      return new Response("Not Found", { status: 404 });
    };

    const link = await generateFirebaseVerificationLink({
      projectId: "gen-lang-client-0009572581",
      email: "student@example.com",
      origin: "https://zana-ai.tech",
      serviceAccount: sa,
      fetchFn: mockFetch,
    });

    assert.strictEqual(link, "https://zana-ai.tech/auth/action?mode=verifyEmail&oobCode=REAL_OOB_999");
    const oobCall = calls.find((c) => c.url.includes("accounts:sendOobCode"));
    assert.ok(oobCall?.body);
    const parsedBody = JSON.parse(oobCall.body);
    assert.strictEqual(parsedBody.requestType, "VERIFY_EMAIL");
    assert.strictEqual(parsedBody.returnOobLink, true);
    assert.strictEqual(parsedBody.canHandleCodeInApp, true);
    assert.strictEqual(parsedBody.continueUrl, "https://zana-ai.tech/auth/action");
  });

  test("sendVerificationEmailViaResend posts branded email to Resend API", async () => {
    let capturedAuth = "";
    let capturedPayload: Record<string, unknown> = {};

    const mockFetch: typeof fetch = async (_input, init) => {
      const headers = init?.headers as Record<string, string>;
      capturedAuth = headers.Authorization;
      capturedPayload = JSON.parse(String(init?.body || "{}"));
      return new Response(JSON.stringify({ id: "email_123" }), { status: 200 });
    };

    const res = await sendVerificationEmailViaResend({
      apiKey: "re_test_key",
      fromEmail: "ZANA Academy <noreply@zana-ai.tech>",
      toEmail: "student@example.com",
      verificationUrl: "https://zana-ai.tech/auth/action?mode=verifyEmail&oobCode=OOB1",
      displayName: "ئاری",
      fetchFn: mockFetch,
    });

    assert.strictEqual(res.id, "email_123");
    assert.strictEqual(capturedAuth, "Bearer re_test_key");
    assert.strictEqual(capturedPayload.from, "ZANA Academy <noreply@zana-ai.tech>");
    assert.deepStrictEqual(capturedPayload.to, ["student@example.com"]);
    assert.strictEqual(
      String(capturedPayload.html).includes("https://zana-ai.tech/auth/action?mode=verifyEmail&amp;oobCode=OOB1"),
      true
    );
  });

  test("handleSendVerificationEmailRequest requires auth (401) and checks provider config (503)", async () => {
    const unauthReq = new Request("https://zana-ai.tech/api/auth/email/send-verification", {
      method: "POST",
    });
    const unauthRes = await handleSendVerificationEmailRequest(unauthReq, {}, { "Content-Type": "application/json" });
    assert.strictEqual(unauthRes.status, 401);

    const authReq = new Request("https://zana-ai.tech/api/auth/email/send-verification", {
      method: "POST",
      headers: { Authorization: "Bearer test-student-uid-1" },
    });
    const unconfigRes = await handleSendVerificationEmailRequest(authReq, {}, { "Content-Type": "application/json" });
    assert.strictEqual(unconfigRes.status, 503);
    const body = (await unconfigRes.json()) as { error?: string };
    assert.strictEqual(body.error, "EMAIL_PROVIDER_NOT_CONFIGURED");
  });

  test("handleSendVerificationEmailRequest sends email and enforces 60s cooldown (429)", async () => {
    const sa = await createEphemeralServiceAccount();
    const kvStore = new Map<string, string>();
    const mockKv = {
      get: async (k: string) => kvStore.get(k) ?? null,
      put: async (k: string, v: string) => {
        kvStore.set(k, v);
      },
    };

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://oauth2.googleapis.com/token") {
        return new Response(JSON.stringify({ access_token: "mock-oauth-token" }), { status: 200 });
      }
      if (url.includes("accounts:sendOobCode")) {
        return new Response(
          JSON.stringify({
            oobLink:
              "https://gen-lang-client-0009572581.firebaseapp.com/__/auth/action?mode=verifyEmail&oobCode=LIVE_OOB_1",
          }),
          { status: 200 }
        );
      }
      if (url === "https://api.resend.com/emails") {
        return new Response(JSON.stringify({ id: "re_msg_1" }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    };

    const env = {
      FIREBASE_PROJECT_ID: "gen-lang-client-0009572581",
      FIREBASE_SERVICE_ACCOUNT_KEY: JSON.stringify(sa),
      RESEND_API_KEY: "re_test_key",
      RESEND_FROM_EMAIL: "ZANA Academy <noreply@zana-ai.tech>",
      RATE_LIMIT_KV: mockKv,
    };

    const req1 = new Request("https://zana-ai.tech/api/auth/email/send-verification", {
      method: "POST",
      headers: { Authorization: "Bearer test-student-uid-2", "Content-Type": "application/json" },
      body: JSON.stringify({ origin: "https://zana-ai.tech", displayName: "Zana Student" }),
    });
    const res1 = await handleSendVerificationEmailRequest(req1, env, { "Content-Type": "application/json" }, mockFetch);
    assert.strictEqual(res1.status, 200);
    const body1 = (await res1.json()) as { ok?: boolean; provider?: string };
    assert.strictEqual(body1.ok, true);
    assert.strictEqual(body1.provider, "resend");

    const req2 = new Request("https://zana-ai.tech/api/auth/email/send-verification", {
      method: "POST",
      headers: { Authorization: "Bearer test-student-uid-2", "Content-Type": "application/json" },
      body: JSON.stringify({ origin: "https://zana-ai.tech" }),
    });
    const res2 = await handleSendVerificationEmailRequest(req2, env, { "Content-Type": "application/json" }, mockFetch);
    assert.strictEqual(res2.status, 429);
  });

  test("SEC-05: isEmailVerificationSatisfied & verifyAuthWorker enforce verification for password users only", async () => {
    const makeJwt = (payload: Record<string, unknown>) => {
      const encode = (obj: unknown) =>
        Buffer.from(JSON.stringify(obj)).toString("base64url");
      return `${encode({ alg: "RS256", kid: "test-kid" })}.${encode(payload)}.test-sig`;
    };
    const now = Math.floor(Date.now() / 1000);
    const baseClaims = {
      aud: "gen-lang-client-0009572581",
      iss: "https://securetoken.google.com/gen-lang-client-0009572581",
      iat: now - 60,
      exp: now + 3600,
      sub: "uid-sec05-1",
      email: "student@example.com",
    };

    // 1. Unverified password user -> blocked (403) on protected routes, allowed when requireEmailVerified: false
    const unverifiedToken = makeJwt({
      ...baseClaims,
      email_verified: false,
      firebase: { sign_in_provider: "password" },
    });
    const blockedRes = await verifyAuthWorker(
      new Request("https://zana-ai.tech/api/chat", {
        method: "POST",
        headers: { Authorization: `Bearer ${unverifiedToken}` },
      }),
      { FIREBASE_PROJECT_ID: "gen-lang-client-0009572581" }
    );
    assert.ok(blockedRes instanceof Response);
    assert.strictEqual(blockedRes.status, 403);
    const blockedJson = (await blockedRes.json()) as { error?: string };
    assert.strictEqual(blockedJson.error, "EMAIL_NOT_VERIFIED");

    const allowedPreVerify = await verifyAuthWorker(
      new Request("https://zana-ai.tech/api/auth/email/send-verification", {
        method: "POST",
        headers: { Authorization: `Bearer ${unverifiedToken}` },
      }),
      { FIREBASE_PROJECT_ID: "gen-lang-client-0009572581" },
      undefined,
      { requireEmailVerified: false }
    );
    assert.ok(!(allowedPreVerify instanceof Response));
    assert.strictEqual(allowedPreVerify.user.uid, "uid-sec05-1");

    // 2. Verified password user -> allowed
    const verifiedToken = makeJwt({
      ...baseClaims,
      email_verified: true,
      firebase: { sign_in_provider: "password" },
    });
    const verifiedRes = await verifyAuthWorker(
      new Request("https://zana-ai.tech/api/chat", {
        method: "POST",
        headers: { Authorization: `Bearer ${verifiedToken}` },
      }),
      { FIREBASE_PROJECT_ID: "gen-lang-client-0009572581" }
    );
    assert.ok(!(verifiedRes instanceof Response));
    assert.strictEqual(isEmailVerificationSatisfied(verifiedRes.user), true);

    // 3. Google & Phone users -> unaffected
    assert.strictEqual(
      isEmailVerificationSatisfied({
        uid: "g-1",
        claims: { ...baseClaims, uid: "g-1", firebase: { sign_in_provider: "google.com" } },
      }),
      true
    );
    assert.strictEqual(
      isEmailVerificationSatisfied({
        uid: "p-1",
        claims: { ...baseClaims, uid: "p-1", firebase: { sign_in_provider: "phone" } },
      }),
      true
    );

    // 4. Expired token -> 401
    const expiredToken = makeJwt({
      ...baseClaims,
      exp: now - 60,
      email_verified: true,
      firebase: { sign_in_provider: "password" },
    });
    const expiredRes = await verifyAuthWorker(
      new Request("https://zana-ai.tech/api/chat", {
        method: "POST",
        headers: { Authorization: `Bearer ${expiredToken}` },
      }),
      { FIREBASE_PROJECT_ID: "gen-lang-client-0009572581" }
    );
    assert.ok(expiredRes instanceof Response);
    assert.strictEqual(expiredRes.status, 401);
  });
});
