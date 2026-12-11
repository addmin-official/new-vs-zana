export interface VerifiedTokenClaims {
  uid: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  phone_number?: string;
  role?: string;
  firebase?: {
    sign_in_provider?: string;
    identities?: Record<string, unknown>;
    [key: string]: unknown;
  };
  [key: string]: unknown;
  aud: string;
  iss: string;
  exp: number;
  iat: number;
  auth_time?: number;
}

export interface VerifyTokenOptions {
  isProduction?: boolean;
  allowTestMock?: boolean;
}

interface JWKKey {
  kty: string;
  alg: string;
  use: string;
  kid: string;
  n: string;
  e: string;
}

let cachedJwks: { keys: JWKKey[] } | null = null;
let jwksCacheExp = 0;

export async function verifyFirebaseIdToken(
  idToken: string | null,
  overrideProjectId?: string,
  options?: VerifyTokenOptions
): Promise<VerifiedTokenClaims> {
  if (!idToken || typeof idToken !== "string" || !idToken.trim()) {
    throw new Error("Missing or empty Firebase ID token");
  }

  const parts = idToken.split(".");
  if (parts.length !== 3) {
    throw new Error("Invalid Firebase ID token structure");
  }

  const [headerStr, payloadStr, signatureStr] = parts;

  let header: Record<string, unknown>;
  let payload: Record<string, unknown>;
  try {
    header = JSON.parse(fromBase64Url(headerStr));
    payload = JSON.parse(fromBase64Url(payloadStr));
  } catch {
    throw new Error("Failed to parse Firebase token structure");
  }

  if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid.trim()) {
    throw new Error("Invalid token header algorithm or missing key ID (kid)");
  }

  const nowInSecs = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || nowInSecs > payload.exp) {
    throw new Error("Firebase ID token has expired");
  }

  if (typeof payload.iat !== "number" || payload.iat > nowInSecs) {
    throw new Error("Firebase ID token issued in the future");
  }

  if (typeof payload.auth_time === "number" && payload.auth_time > nowInSecs) {
    throw new Error("Firebase ID token auth_time in the future");
  }

  if (!payload.sub || typeof payload.sub !== "string" || !payload.sub.trim()) {
    throw new Error("Firebase ID token missing subject (sub) claim");
  }

  const expectedProjectId =
    overrideProjectId ||
    (typeof process !== "undefined" ? process.env?.FIREBASE_PROJECT_ID : undefined) ||
    "gen-lang-client-0009572581";

  if (!expectedProjectId) {
    throw new Error("FIREBASE_PROJECT_ID is not configured");
  }

  if (payload.aud !== expectedProjectId) {
    throw new Error("Firebase token audience mismatch");
  }

  if (payload.iss !== `https://securetoken.google.com/${expectedProjectId}`) {
    throw new Error("Firebase token issuer mismatch");
  }

  const isProduction =
    options?.isProduction === true ||
    (typeof process !== "undefined" &&
      (process.env?.NODE_ENV === "production" || process.env?.ZANA_ENV === "production"));
  const envIsTest =
    typeof process !== "undefined" &&
    (process.env?.NODE_ENV === "test" || process.env?.ZANA_ENV === "test") &&
    process.env?.ALLOW_TEST_AUTH_MOCK === "true";
  const isExplicitTestMode =
    !isProduction && (options?.allowTestMock !== undefined ? options.allowTestMock === true : envIsTest);

  if (isExplicitTestMode) {
    return {
      uid: payload.sub as string,
      email: typeof payload.email === "string" ? payload.email : undefined,
      email_verified: typeof payload.email_verified === "boolean" ? payload.email_verified : undefined,
      name: typeof payload.name === "string" ? payload.name : undefined,
      phone_number: typeof payload.phone_number === "string" ? payload.phone_number : undefined,
      role: typeof payload.role === "string" ? payload.role : undefined,
      admin: payload.admin === true,
      firebase:
        payload.firebase && typeof payload.firebase === "object"
          ? (payload.firebase as { sign_in_provider?: string; identities?: Record<string, unknown>; [key: string]: unknown })
          : undefined,
      aud: String(payload.aud),
      iss: String(payload.iss),
      exp: payload.exp as number,
      iat: payload.iat as number,
      auth_time: typeof payload.auth_time === "number" ? payload.auth_time : undefined,
    };
  }

  // Fetch JWKs
  const jwks = await getGoogleJwks();
  const jwk = jwks.keys.find((key) => key.kid === header.kid);
  if (!jwk) {
    // Refresh cache once if kid not found
    cachedJwks = null;
    const refreshedJwks = await getGoogleJwks();
    const refreshedJwk = refreshedJwks.keys.find((key) => key.kid === header.kid);
    if (!refreshedJwk) {
      throw new Error(`No matching JWK found for kid: ${header.kid}`);
    }
    return verifySignature(headerStr, payloadStr, signatureStr, refreshedJwk, payload);
  }

  return verifySignature(headerStr, payloadStr, signatureStr, jwk, payload);
}

async function verifySignature(
  headerStr: string,
  payloadStr: string,
  signatureStr: string,
  jwk: JWKKey,
  payload: Record<string, unknown>
): Promise<VerifiedTokenClaims> {
  const globalCrypto = (globalThis as unknown as { crypto?: Crypto }).crypto;
  const cryptoApi = typeof crypto !== "undefined" && crypto.subtle ? crypto : globalCrypto;
  if (!cryptoApi || !cryptoApi.subtle) {
    throw new Error("Web Crypto API unavailable in current environment");
  }

  const publicKey = await cryptoApi.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );

  const rawSig = base64UrlToUint8Array(signatureStr);
  const encoder = new TextEncoder();
  const rawData = encoder.encode(`${headerStr}.${payloadStr}`);

  const isValid = await cryptoApi.subtle.verify("RSASSA-PKCS1-v1_5", publicKey, rawSig, rawData);
  if (!isValid) {
    throw new Error("Firebase ID token RS256 signature verification failed");
  }

  return {
    uid: String(payload.sub),
    email: typeof payload.email === "string" ? payload.email : undefined,
    email_verified: typeof payload.email_verified === "boolean" ? payload.email_verified : undefined,
    name: typeof payload.name === "string" ? payload.name : undefined,
    phone_number: typeof payload.phone_number === "string" ? payload.phone_number : undefined,
    role: typeof payload.role === "string" ? payload.role : undefined,
    admin: payload.admin === true,
    firebase:
      payload.firebase && typeof payload.firebase === "object"
        ? (payload.firebase as { sign_in_provider?: string; identities?: Record<string, unknown>; [key: string]: unknown })
        : undefined,
    aud: String(payload.aud),
    iss: String(payload.iss),
    exp: Number(payload.exp),
    iat: Number(payload.iat),
    auth_time: typeof payload.auth_time === "number" ? payload.auth_time : undefined,
  };
}

async function getGoogleJwks(): Promise<{ keys: JWKKey[] }> {
  if (cachedJwks && Date.now() < jwksCacheExp) {
    return cachedJwks;
  }

  const res = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com");
  const json = (await res.json()) as unknown;
  if (!json || typeof json !== "object" || !Array.isArray((json as Record<string, unknown>).keys)) {
    throw new Error("Invalid Google JWK response shape");
  }

  const keys = (json as { keys: unknown[] }).keys.filter((k): k is JWKKey => {
    if (!k || typeof k !== "object") return false;
    const keyObj = k as Record<string, unknown>;
    return (
      typeof keyObj.kty === "string" &&
      typeof keyObj.alg === "string" &&
      typeof keyObj.use === "string" &&
      typeof keyObj.kid === "string" &&
      typeof keyObj.n === "string" &&
      typeof keyObj.e === "string"
    );
  });

  if (keys.length === 0) {
    throw new Error("Google JWK set contains no valid RS256 keys");
  }

  const cacheControl = res.headers.get("cache-control") || "";
  let maxAge = 3600;
  const match = cacheControl.match(/max-age=(\d+)/);
  if (match) {
    maxAge = parseInt(match[1], 10);
  }

  cachedJwks = { keys };
  jwksCacheExp = Date.now() + maxAge * 1000;
  return cachedJwks;
}

function base64UrlToUint8Array(str: string): Uint8Array {
  let base64 = str.replace(/-/g, "+").replace(/_/g, "/");
  while (base64.length % 4) {
    base64 += "=";
  }
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function fromBase64Url(str: string): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(str, "base64url").toString("utf8");
  }
  let base64 = str.replace(/-/g, "+").replace(/_/g, "/");
  while (base64.length % 4) {
    base64 += "=";
  }
  return decodeURIComponent(escape(atob(base64)));
}
