import { parseServiceAccount } from "../auth/customTokenService.ts";

interface FcmEnvironment {
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_SERVICE_ACCOUNT_KEY?: string;
  FIREBASE_SERVICE_ACCOUNT_JSON?: string;
}

interface FcmSendResult {
  ok: boolean;
  messageId?: string;
  error?: string;
  permanentFailure?: boolean;
}

let cachedAccessToken: { value: string; expiresAt: number } | null = null;

function base64UrlEncode(value: string | ArrayBuffer): string {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function createAccessToken(env: FcmEnvironment): Promise<string> {
  if (cachedAccessToken && cachedAccessToken.expiresAt > Date.now() + 60_000) {
    return cachedAccessToken.value;
  }

  const serviceAccount = parseServiceAccount(
    env.FIREBASE_SERVICE_ACCOUNT_KEY || env.FIREBASE_SERVICE_ACCOUNT_JSON
  );
  if (!serviceAccount?.client_email || !serviceAccount.private_key) {
    throw new Error("FCM_SERVICE_ACCOUNT_NOT_CONFIGURED");
  }

  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64UrlEncode(JSON.stringify({
    iss: serviceAccount.client_email,
    sub: serviceAccount.client_email,
    aud: "https://oauth2.googleapis.com/token",
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    iat: now,
    exp: now + 3600,
  }));
  const unsignedToken = `${header}.${claims}`;
  const pem = serviceAccount.private_key
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const binary = atob(pem);
  const keyBytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    "pkcs8",
    keyBytes.buffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(unsignedToken)
  );
  const assertion = `${unsignedToken}.${base64UrlEncode(signature)}`;
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  if (!response.ok) throw new Error(`FCM_OAUTH_FAILED_${response.status}`);
  const tokenResponse = await response.json() as { access_token?: string; expires_in?: number };
  if (!tokenResponse.access_token) throw new Error("FCM_OAUTH_TOKEN_MISSING");
  cachedAccessToken = {
    value: tokenResponse.access_token,
    expiresAt: Date.now() + Math.max(60, tokenResponse.expires_in || 3600) * 1000,
  };
  return tokenResponse.access_token;
}

export async function sendFcmWebPush(
  env: FcmEnvironment,
  input: { token: string; title: string; body: string; link?: string; tag?: string }
): Promise<FcmSendResult> {
  const projectId = env.FIREBASE_PROJECT_ID;
  if (!projectId || !input.token || !input.title || !input.body) {
    return { ok: false, error: "FCM_CONFIGURATION_OR_PAYLOAD_INVALID" };
  }

  try {
    const accessToken = await createAccessToken(env);
    const targetUrl = new URL(input.link || "/", "https://zana-ai.tech").href;
    const response = await fetch(
      `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: {
            token: input.token,
            // Data-only messages are rendered by the dedicated service worker to avoid
            // duplicate browser notifications from Firebase's automatic display path.
            data: {
              title: input.title,
              body: input.body,
              url: targetUrl,
              tag: input.tag || "zana-notification",
            },
            webpush: {
              headers: { TTL: "3600", Urgency: "normal" },
              fcmOptions: { link: targetUrl },
            },
          },
        }),
      }
    );

    const result = await response.json().catch(() => ({})) as {
      name?: string;
      error?: { message?: string; details?: Array<{ errorCode?: string }> };
    };
    if (!response.ok) {
      const permanentFailure =
        response.status === 404 ||
        result.error?.details?.some((detail) => detail.errorCode === "UNREGISTERED") === true;
      return {
        ok: false,
        error: result.error?.message || `FCM_SEND_FAILED_${response.status}`,
        permanentFailure,
      };
    }
    return { ok: true, messageId: result.name };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "FCM_SEND_FAILED",
    };
  }
}
