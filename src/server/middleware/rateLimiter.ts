export interface RateLimitKVStore {
  get: (key: string, type?: string) => Promise<string | Record<string, unknown> | null>;
  put: (key: string, val: string, options?: { expirationTtl?: number }) => Promise<void>;
}

export interface RateLimitEnvLike {
  RATE_LIMIT_KV?: RateLimitKVStore;
  LEARNING_RECORDS_KV?: RateLimitKVStore;
  [key: string]: unknown;
}

// In-memory atomic promise chain to prevent race conditions during concurrent requests in edge isolates
const activeKeyLocks = new Map<string, Promise<void>>();

async function withAtomicKeyLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const currentLock = activeKeyLocks.get(key) || Promise.resolve();
  let release: () => void;
  const newLock = new Promise<void>((resolve) => {
    release = resolve;
  });
  activeKeyLocks.set(key, currentLock.then(() => newLock));

  try {
    await currentLock;
    return await task();
  } finally {
    release!();
    if (activeKeyLocks.get(key) === newLock) {
      activeKeyLocks.delete(key);
    }
  }
}

export async function enforceAiRateLimit(
  env: RateLimitEnvLike | Record<string, unknown> | undefined,
  studentId: string
): Promise<void> {
  const windowSeconds = 3600; // 1 Hour
  const maxRequests = 50; // Pilot limit per student per hour

  const key = `ratelimit:${studentId}`;

  // Prioritize RATE_LIMIT_KV, fallback to LEARNING_RECORDS_KV for backward compatibility
  const envLike = env as RateLimitEnvLike | undefined;
  const kv = envLike?.RATE_LIMIT_KV || envLike?.LEARNING_RECORDS_KV;
  if (!kv) {
    return;
  }

  // Atomically serialize read-increment-write to prevent race conditions
  return withAtomicKeyLock(key, async () => {
    const currentUsageData = await kv.get(key);
    const count = typeof currentUsageData === "string" ? parseInt(currentUsageData, 10) : 0;

    if (count >= maxRequests) {
      console.warn(`[Rate Limit Exceeded] Student: ${studentId}`);
      throw new Error("RATE_LIMIT_EXCEEDED");
    }

    await kv.put(key, (count + 1).toString(), { expirationTtl: windowSeconds });
  });
}

/**
 * Safely normalizes an IP address for rate-limit key construction.
 * Falls back to "unknown" if missing or malformed.
 */
export function normalizeRateLimitIp(rawIp: string | null | undefined): string {
  if (!rawIp || typeof rawIp !== "string") return "unknown";
  const first = rawIp.split(",")[0].trim();
  if (!first || first.length > 64 || !/^[a-fA-F0-9.:_-]+$/.test(first)) {
    return "unknown";
  }
  return first;
}

/**
 * Shared KV-backed limiter for authenticated mutation endpoints.
 * Production/staging fail closed when RATE_LIMIT_KV is unavailable; local/test keeps
 * the existing isolate-local global limiter as its fallback.
 */
export async function enforceAuthenticatedWriteRateLimit(
  env: RateLimitEnvLike | Record<string, unknown> | undefined,
  scope: string,
  userId: string,
  rawIp: string | null | undefined,
  options: { maxRequests?: number; windowSeconds?: number; now?: number } = {}
): Promise<{ mode: "kv" | "local-fallback"; count?: number }> {
  const safeScope = /^[a-z0-9_-]{1,40}$/i.test(scope) ? scope : "invalid_scope";
  const safeUserId = typeof userId === "string" ? userId.trim().slice(0, 128) : "";
  if (!safeUserId) throw new Error("RATE_LIMIT_ID_REQUIRED");
  const maxRequests = options.maxRequests ?? 10;
  const windowSeconds = options.windowSeconds ?? 3600;
  const now = options.now ?? Date.now();
  const clientIp = normalizeRateLimitIp(rawIp);
  const envLike = env as (RateLimitEnvLike & { ZANA_ENV?: string }) | undefined;
  const kv = envLike?.RATE_LIMIT_KV;
  const requiresSharedKv = envLike?.ZANA_ENV === "production" || envLike?.ZANA_ENV === "staging" ||
    (typeof process !== "undefined" && (process.env?.NODE_ENV === "production" || process.env?.ZANA_ENV === "production" || process.env?.ZANA_ENV === "staging"));
  if (!kv) {
    if (requiresSharedKv) throw new Error("RATE_LIMIT_BACKEND_ERROR");
    return { mode: "local-fallback" };
  }
  const windowBucket = Math.floor(now / (windowSeconds * 1000));
  const key = "ratelimit:write:" + safeScope + ":" + safeUserId + ":" + clientIp + ":" + windowBucket;
  return withAtomicKeyLock(key, async () => {
    let rawCount: string | Record<string, unknown> | null;
    try { rawCount = await kv.get(key); } catch { throw new Error("RATE_LIMIT_BACKEND_ERROR"); }
    const count = typeof rawCount === "string" ? parseInt(rawCount, 10) || 0 : 0;
    if (count >= maxRequests) throw new Error("RATE_LIMIT_EXCEEDED");
    const nextCount = count + 1;
    try { await kv.put(key, String(nextCount), { expirationTtl: windowSeconds }); } catch { throw new Error("RATE_LIMIT_BACKEND_ERROR"); }
    return { mode: "kv", count: nextCount };
  });
}

/**
 * Shared KV-backed rate limiter for public referral validation (`GET /api/referrals/validate`).
 * - Uses RATE_LIMIT_KV when bound with bounded 60s TTL.
 * - Note on distributed semantics: `withAtomicKeyLock` serializes concurrent requests within
 *   a single Worker isolate, while Cloudflare KV is eventually consistent across edge POPs
 *   (strict cross-POP atomicity would require a Durable Object counter).
 * - Fails closed with RATE_LIMIT_BACKEND_ERROR on KV read/write failure or missing KV in staging/production.
 * - Allows explicit local fallback only in local/test environments without RATE_LIMIT_KV.
 */
export async function enforceReferralValidateRateLimit(
  env: RateLimitEnvLike | Record<string, unknown> | undefined,
  rawIp: string | null | undefined,
  options: { maxRequests?: number; windowSeconds?: number; now?: number } = {}
): Promise<{ mode: "kv" | "local-fallback"; count?: number }> {
  const maxRequests = options.maxRequests ?? 30;
  const windowSeconds = options.windowSeconds ?? 60;
  const now = options.now ?? Date.now();
  const clientIp = normalizeRateLimitIp(rawIp);

  const envLike = env as (RateLimitEnvLike & { ZANA_ENV?: string }) | undefined;
  const kv = envLike?.RATE_LIMIT_KV;
  const requiresSharedKv =
    envLike?.ZANA_ENV === "production" ||
    envLike?.ZANA_ENV === "staging" ||
    (typeof process !== "undefined" &&
      (process.env?.NODE_ENV === "production" ||
        process.env?.ZANA_ENV === "production" ||
        process.env?.ZANA_ENV === "staging"));

  if (!kv) {
    if (requiresSharedKv) {
      throw new Error("RATE_LIMIT_BACKEND_ERROR");
    }
    return { mode: "local-fallback" };
  }

  // Fixed 1-minute window bucket prevents sliding-window TTL drift under concurrent requests
  const windowBucket = Math.floor(now / (windowSeconds * 1000));
  const key = `ratelimit:ref_validate:${clientIp}:${windowBucket}`;

  return withAtomicKeyLock(key, async () => {
    let rawCount: string | Record<string, unknown> | null;
    try {
      rawCount = await kv.get(key);
    } catch {
      throw new Error("RATE_LIMIT_BACKEND_ERROR");
    }

    const count = typeof rawCount === "string" ? parseInt(rawCount, 10) || 0 : 0;
    if (count >= maxRequests) {
      throw new Error("RATE_LIMIT_EXCEEDED");
    }

    const nextCount = count + 1;
    try {
      await kv.put(key, String(nextCount), { expirationTtl: windowSeconds });
    } catch {
      throw new Error("RATE_LIMIT_BACKEND_ERROR");
    }

    return { mode: "kv", count: nextCount };
  });
}
