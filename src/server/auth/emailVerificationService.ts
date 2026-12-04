/**
 * ZANA Platform - Backend Email Verification Link & Delivery Service
 *
 * Uses pure Web Crypto (Cloudflare Worker compatible) to:
 * 1. Exchange a Firebase Service Account JWT for a Google Identity Toolkit OAuth2 token.
 * 2. Generate a genuine Firebase VERIFY_EMAIL oobCode via accounts:sendOobCode (returnOobLink: true).
 * 3. Build a direct, scanner-safe ZANA action URL: https://zana-ai.tech/auth/action?mode=verifyEmail&oobCode=...
 * 4. Deliver the verification email via Resend (https://api.resend.com/emails).
 */

import { parseServiceAccount, type FirebaseServiceAccount } from "./customTokenService.ts";
import { verifyAuthWorker } from "../middleware/authMiddleware.ts";

const ALLOWED_ACTION_HOST_PATTERNS = [
  /^zana-ai\.tech$/i,
  /^app\.zana-ai\.tech$/i,
  /^www\.zana-ai\.tech$/i,
  /^zana\.idggov\.tech$/i,
  /\.workers\.dev$/i,
  /^localhost$/i,
  /^127\.0\.0\.1$/i,
];

const DEFAULT_PRODUCTION_ORIGIN = "https://zana-ai.tech";
const DEFAULT_FROM_EMAIL = "ZANA Academy <noreply@zana-ai.tech>";

export function resolveSafeFromEmail(rawFrom?: string): string {
  if (!rawFrom || typeof rawFrom !== "string") return DEFAULT_FROM_EMAIL;
  const cleaned = rawFrom.trim().replace(/^["']|["']$/g, "").trim();
  const isValidPlain = /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(cleaned);
  const isValidNamed = /^[^<>]+<[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>$/.test(cleaned);
  return isValidPlain || isValidNamed ? cleaned : DEFAULT_FROM_EMAIL;
}
const RESEND_API_URL = "https://api.resend.com/emails";
const COOLDOWN_SECONDS = 60;
const MAX_EMAILS_PER_HOUR = 5;

const inMemoryCooldowns = new Map<string, { lastSentAt: number; hourlyCount: number; windowStart: number }>();

function base64UrlEncodeStr(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function bufferToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const clean = pem
    .replace(/-----BEGIN[ A-Z0-9_-]+-----/g, "")
    .replace(/-----END[ A-Z0-9_-]+-----/g, "")
    .replace(/\s+/g, "");
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export function resolveSafeActionOrigin(candidate?: string): string {
  if (!candidate) return DEFAULT_PRODUCTION_ORIGIN;
  try {
    const parsed = new URL(candidate.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return DEFAULT_PRODUCTION_ORIGIN;
    }
    if (parsed.protocol === "http:" && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") {
      return DEFAULT_PRODUCTION_ORIGIN;
    }
    // www.zana-ai.tech is not in Firebase authorizedDomains; canonicalize to zana-ai.tech
    if (/^www\.zana-ai\.tech$/i.test(parsed.hostname)) {
      return DEFAULT_PRODUCTION_ORIGIN;
    }
    if (ALLOWED_ACTION_HOST_PATTERNS.some((pattern) => pattern.test(parsed.hostname))) {
      return parsed.origin;
    }
  } catch {
    // Fall back to canonical origin
  }
  return DEFAULT_PRODUCTION_ORIGIN;
}

export function resolveSafeReturnTo(candidate?: string): "/register" | "/login" | undefined {
  if (!candidate || typeof candidate !== "string") return undefined;
  const clean = candidate.trim().replace(/\/+$/, "");
  if (clean === "/register" || clean === "/login") return clean;
  return undefined;
}

/**
 * Extract the Firebase oobCode from Google's oobLink and construct a direct
 * scanner-safe ZANA /auth/action URL.
 */
export function buildDirectAppVerificationUrl(
  oobLink: string,
  origin?: string,
  returnTo?: "/register" | "/login"
): string {
  const safeOrigin = resolveSafeActionOrigin(origin);
  const parsed = new URL(oobLink);
  const oobCode = parsed.searchParams.get("oobCode")?.trim();
  if (!oobCode) {
    throw new Error("Identity Toolkit did not return a valid oobCode.");
  }
  const target = new URL("/auth/action", safeOrigin);
  target.searchParams.set("mode", "verifyEmail");
  target.searchParams.set("oobCode", oobCode);
  const safeReturnTo = resolveSafeReturnTo(returnTo);
  if (safeReturnTo) {
    target.searchParams.set("returnTo", safeReturnTo);
  }
  return target.toString();
}

/**
 * Mint an OAuth2 access token for Google Identity Toolkit using Web Crypto RS256.
 */
export async function getGoogleIdentityAccessToken(
  serviceAccount: FirebaseServiceAccount,
  fetchFn: typeof fetch = fetch
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncodeStr(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64UrlEncodeStr(
    JSON.stringify({
      iss: serviceAccount.client_email,
      sub: serviceAccount.client_email,
      aud: "https://oauth2.googleapis.com/token",
      scope: "https://www.googleapis.com/auth/identitytoolkit https://www.googleapis.com/auth/firebase",
      iat: now,
      exp: now + 3600,
    })
  );
  const signingInput = `${header}.${payload}`;

  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(serviceAccount.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    new TextEncoder().encode(signingInput)
  );
  const assertion = `${signingInput}.${bufferToBase64Url(signature)}`;

  const tokenRes = await fetchFn("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }).toString(),
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text().catch(() => "");
    throw new Error(`Google OAuth2 token exchange failed (${tokenRes.status}): ${errText.slice(0, 200)}`);
  }

  const tokenData = (await tokenRes.json()) as { access_token?: string };
  if (!tokenData.access_token) {
    throw new Error("Google OAuth2 response missing access_token.");
  }
  return tokenData.access_token;
}

/**
 * Generate a Firebase VERIFY_EMAIL oobLink via Identity Toolkit accounts:sendOobCode
 * with returnOobLink: true (Firebase does not send the email itself).
 */
export async function generateFirebaseVerificationLink(options: {
  projectId: string;
  email: string;
  origin?: string;
  returnTo?: "/register" | "/login";
  serviceAccount: FirebaseServiceAccount;
  fetchFn?: typeof fetch;
}): Promise<string> {
  const fetchFn = options.fetchFn || fetch;
  const safeOrigin = resolveSafeActionOrigin(options.origin);
  const accessToken = await getGoogleIdentityAccessToken(options.serviceAccount, fetchFn);

  const endpoint = `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(
    options.projectId
  )}/accounts:sendOobCode`;

  const res = await fetchFn(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      requestType: "VERIFY_EMAIL",
      email: options.email,
      continueUrl: `${safeOrigin}/auth/action`,
      canHandleCodeInApp: true,
      returnOobLink: true,
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Identity Toolkit sendOobCode failed (${res.status}): ${errText.slice(0, 200)}`);
  }

  const data = (await res.json()) as { oobLink?: string };
  if (!data.oobLink) {
    throw new Error("Identity Toolkit did not return oobLink.");
  }

  return buildDirectAppVerificationUrl(data.oobLink, safeOrigin, options.returnTo);
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Build a clean bilingual (Sorani Kurdish + English) verification email HTML body.
 */
export function buildVerificationEmailHtml(options: {
  verificationUrl: string;
  displayName?: string;
}): string {
  const safeUrl = escapeHtml(options.verificationUrl);
  const safeName = options.displayName ? escapeHtml(options.displayName.trim()) : "قوتابی ئازیز";

  return `<!DOCTYPE html>
<html lang="ckb" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>پشتڕاستکردنەوەی ئیمەیڵ — زانا</title>
</head>
<body style="margin:0;padding:24px;background-color:#0f172a;font-family:Tahoma,Arial,sans-serif;color:#e2e8f0;direction:rtl;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background-color:#1e293b;border-radius:20px;border:1px solid #334155;overflow:hidden;">
    <tr>
      <td style="padding:28px 28px 16px;text-align:center;background:linear-gradient(135deg,#312e81,#1e293b);">
        <div style="font-size:26px;font-weight:900;color:#ffffff;margin-bottom:6px;">زانا • ZANA</div>
        <div style="font-size:13px;color:#c7d2fe;">پشتڕاستکردنەوەی ناونیشانی ئیمەیڵ • Email Verification</div>
      </td>
    </tr>
    <tr>
      <td style="padding:28px;text-align:right;line-height:1.8;font-size:14px;color:#e2e8f0;">
        <p style="margin:0 0 14px;font-weight:bold;color:#ffffff;">سڵاو ${safeName}،</p>
        <p style="margin:0 0 18px;">
          سوپاس بۆ تۆمارکردنت لە پلاتفۆرمی <strong>زانا</strong>. بۆ تەواوکردنی هەژمارەکەت و چوونەژوورەوە، تکایە کرتە لە دوگمەی خوارەوە بکە بۆ پشتڕاستکردنەوەی ئیمەیڵەکەت:
        </p>
        <div style="text-align:center;margin:26px 0;">
          <a href="${safeUrl}" style="display:inline-block;padding:14px 28px;background-color:#4f46e5;color:#ffffff;text-decoration:none;font-weight:bold;font-size:15px;border-radius:12px;">
            پشتڕاستکردنەوەی ئیمەیڵەکەم
          </a>
        </div>
        <p style="margin:0 0 12px;font-size:12px;color:#94a3b8;direction:ltr;text-align:left;">
          Click the button above to verify your email address for ZANA Academy. If you did not create an account, you can safely ignore this email.
        </p>
        <p style="margin:16px 0 6px;font-size:12px;color:#94a3b8;">
          ئەگەر دوگمەکە کاری نەکرد، ئەم لینکە لە وێبگەڕەکەتدا بکەرەوە:
        </p>
        <p style="margin:0;font-size:11px;word-break:break-all;direction:ltr;text-align:left;color:#818cf8;">
          <a href="${safeUrl}" style="color:#818cf8;">${safeUrl}</a>
        </p>
      </td>
    </tr>
    <tr>
      <td style="padding:16px 28px;background-color:#0f172a;text-align:center;font-size:11px;color:#64748b;">
        © 2026 ZANA Academy • zana-ai.tech
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export async function sendVerificationEmailViaResend(options: {
  apiKey: string;
  fromEmail: string;
  toEmail: string;
  verificationUrl: string;
  displayName?: string;
  fetchFn?: typeof fetch;
}): Promise<{ id?: string }> {
  const fetchFn = options.fetchFn || fetch;
  const html = buildVerificationEmailHtml({
    verificationUrl: options.verificationUrl,
    displayName: options.displayName,
  });

  const res = await fetchFn(RESEND_API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${options.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: options.fromEmail,
      to: [options.toEmail],
      subject: "پشتڕاستکردنەوەی ئیمەیڵ لە زانا — Verify your email for ZANA",
      html,
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Resend API error (${res.status}): ${errText.slice(0, 200)}`);
  }

  return (await res.json().catch(() => ({}))) as { id?: string };
}

async function checkEmailVerificationRateLimit(
  uid: string,
  kv?: { get(key: string): Promise<string | Record<string, unknown> | null>; put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void> }
): Promise<{ allowed: boolean; retryAfterSeconds?: number }> {
  const now = Date.now();
  if (kv) {
    const key = `email_verify_rl:${uid}`;
    try {
      const raw = await kv.get(key);
      if (raw) {
        const state = (typeof raw === "string" ? JSON.parse(raw) : raw) as { lastSentAt: number; hourlyCount: number; windowStart: number };
        const elapsedSec = Math.floor((now - state.lastSentAt) / 1000);
        if (elapsedSec < COOLDOWN_SECONDS) {
          return { allowed: false, retryAfterSeconds: COOLDOWN_SECONDS - elapsedSec };
        }
        const sameWindow = now - state.windowStart < 3600_000;
        const nextCount = sameWindow ? state.hourlyCount + 1 : 1;
        if (sameWindow && state.hourlyCount >= MAX_EMAILS_PER_HOUR) {
          return { allowed: false, retryAfterSeconds: Math.max(60, Math.ceil((state.windowStart + 3600_000 - now) / 1000)) };
        }
        await kv.put(
          key,
          JSON.stringify({
            lastSentAt: now,
            hourlyCount: nextCount,
            windowStart: sameWindow ? state.windowStart : now,
          }),
          { expirationTtl: 3600 }
        );
        return { allowed: true };
      }
      await kv.put(
        key,
        JSON.stringify({ lastSentAt: now, hourlyCount: 1, windowStart: now }),
        { expirationTtl: 3600 }
      );
      return { allowed: true };
    } catch {
      // Fall back to in-memory limiter if KV fails
    }
  }

  const prev = inMemoryCooldowns.get(uid);
  if (prev) {
    const elapsedSec = Math.floor((now - prev.lastSentAt) / 1000);
    if (elapsedSec < COOLDOWN_SECONDS) {
      return { allowed: false, retryAfterSeconds: COOLDOWN_SECONDS - elapsedSec };
    }
    const sameWindow = now - prev.windowStart < 3600_000;
    if (sameWindow && prev.hourlyCount >= MAX_EMAILS_PER_HOUR) {
      return { allowed: false, retryAfterSeconds: 300 };
    }
    inMemoryCooldowns.set(uid, {
      lastSentAt: now,
      hourlyCount: sameWindow ? prev.hourlyCount + 1 : 1,
      windowStart: sameWindow ? prev.windowStart : now,
    });
    return { allowed: true };
  }

  inMemoryCooldowns.set(uid, { lastSentAt: now, hourlyCount: 1, windowStart: now });
  return { allowed: true };
}

export interface EmailVerificationEnv {
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_SERVICE_ACCOUNT_KEY?: string;
  FIREBASE_SERVICE_ACCOUNT_JSON?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
  RATE_LIMIT_KV?: {
    get(key: string): Promise<string | Record<string, unknown> | null>;
    put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
  };
  [key: string]: unknown;
}

/**
 * Worker route handler for POST /api/auth/email/send-verification
 */
export async function handleSendVerificationEmailRequest(
  request: Request,
  env: EmailVerificationEnv,
  responseHeaders: Headers | Record<string, string>,
  fetchFn: typeof fetch = fetch
): Promise<Response> {
  const authResult = await verifyAuthWorker(request, env, responseHeaders, {
    requireEmailVerified: false,
  });
  if (authResult instanceof Response) {
    console.warn("[emailVerificationService] Rejected unauthenticated request:", authResult.status);
    return authResult;
  }

  const { user } = authResult;
  const email = user.email?.trim() || "";
  if (!email) {
    console.warn("[emailVerificationService] Missing email in token claims");
    return new Response(
      JSON.stringify({
        ok: false,
        error: "MISSING_EMAIL",
        detail: "ئیمەیڵ لە هەژمارەکەدا بوونی نییە.",
      }),
      { status: 400, headers: responseHeaders }
    );
  }

  if (user.claims?.email_verified === true) {
    console.info("[emailVerificationService] User already verified; skipping send");
    return new Response(
      JSON.stringify({ ok: true, alreadyVerified: true }),
      { status: 200, headers: responseHeaders }
    );
  }

  const resendApiKey = typeof env.RESEND_API_KEY === "string" ? env.RESEND_API_KEY.trim() : "";
  const serviceAccount = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_KEY || env.FIREBASE_SERVICE_ACCOUNT_JSON);
  if (!resendApiKey || !serviceAccount) {
    console.warn("[emailVerificationService] Provider not configured:", {
      hasResendKey: Boolean(resendApiKey),
      hasServiceAccount: Boolean(serviceAccount),
    });
    return new Response(
      JSON.stringify({
        ok: false,
        error: "EMAIL_PROVIDER_NOT_CONFIGURED",
        detail: "خزمەتگوزاری ناردنی ئیمەیڵ ڕێکنەخراوە.",
      }),
      { status: 503, headers: responseHeaders }
    );
  }

  const rateLimit = await checkEmailVerificationRateLimit(user.uid, env.RATE_LIMIT_KV);
  if (!rateLimit.allowed) {
    console.warn("[emailVerificationService] Rate limited (429), retryAfterSeconds:", rateLimit.retryAfterSeconds);
    return new Response(
      JSON.stringify({
        ok: false,
        error: "TOO_MANY_REQUESTS",
        retryAfterSeconds: rateLimit.retryAfterSeconds ?? COOLDOWN_SECONDS,
        detail: "هەوڵی زۆر دراوە. تکایە کەمێکی تر تاقی بکەرەوە.",
      }),
      { status: 429, headers: responseHeaders }
    );
  }

  const body = (await request.json().catch(() => ({}))) as {
    origin?: string;
    displayName?: string;
    returnTo?: string;
  };

  const projectId = (env.FIREBASE_PROJECT_ID || serviceAccount.project_id || "gen-lang-client-0009572581").trim();
  const fromEmail = resolveSafeFromEmail(env.RESEND_FROM_EMAIL);
  const displayName = typeof body.displayName === "string" && body.displayName.trim()
    ? body.displayName.trim()
    : (typeof user.claims?.name === "string" ? user.claims.name : undefined);
  const returnTo = resolveSafeReturnTo(body.returnTo);

  try {
    const verificationUrl = await generateFirebaseVerificationLink({
      projectId,
      email,
      origin: body.origin,
      returnTo,
      serviceAccount,
      fetchFn,
    });

    await sendVerificationEmailViaResend({
      apiKey: resendApiKey,
      fromEmail,
      toEmail: email,
      verificationUrl,
      displayName,
      fetchFn,
    });

    console.info("[emailVerificationService] Verification email delivered via Resend");
    return new Response(
      JSON.stringify({ ok: true, provider: "resend" }),
      { status: 200, headers: responseHeaders }
    );
  } catch (err: unknown) {
    console.error("[emailVerificationService] Failed to send verification email:", (err as Error)?.message || "unknown error");
    return new Response(
      JSON.stringify({
        ok: false,
        error: "EMAIL_DELIVERY_FAILED",
        detail: "ناردنی ئیمەیڵی پشتڕاستکردنەوە سەرکەوتوو نەبوو. تکایە دووبارە هەوڵ بدەرەوە.",
      }),
      { status: 502, headers: responseHeaders }
    );
  }
}
