import test, { describe } from "node:test";
import assert from "node:assert/strict";

process.env.NODE_ENV = "test";
process.env.ALLOW_TEST_AUTH_MOCK = "true";

import worker from "../worker/index.ts";
import {
  enforceReferralValidateRateLimit,
  enforceAuthenticatedWriteRateLimit,
  normalizeRateLimitIp,
  type RateLimitKVStore,
} from "../server/middleware/rateLimiter.ts";

function createMockKv(options: { failGet?: boolean; failPut?: boolean } = {}): RateLimitKVStore & {
  store: Map<string, string>;
} {
  const store = new Map<string, string>();
  return {
    store,
    async get(key: string) {
      if (options.failGet) throw new Error("KV_READ_INTERNAL_SECRET_ERROR");
      return store.get(key) ?? null;
    },
    async put(key: string, val: string) {
      if (options.failPut) throw new Error("KV_WRITE_INTERNAL_SECRET_ERROR");
      store.set(key, val);
    },
  };
}

describe("PATCH 005 — Shared KV Referral Rate Limiting", () => {
  test("1. Normalizes missing and malformed IPs safely", () => {
    assert.equal(normalizeRateLimitIp(undefined), "unknown");
    assert.equal(normalizeRateLimitIp(null), "unknown");
    assert.equal(normalizeRateLimitIp("192.168.1.1, 10.0.0.1"), "192.168.1.1");
    assert.equal(normalizeRateLimitIp("invalid ip with spaces!@#"), "unknown");
    assert.equal(normalizeRateLimitIp("a".repeat(80)), "unknown");
    assert.equal(normalizeRateLimitIp("2001:db8::1"), "2001:db8::1");
  });

  test("2. Enforces shared KV limit, window expiration, and concurrent requests", async () => {
    const kv = createMockKv();
    const env = { RATE_LIMIT_KV: kv, ZANA_ENV: "staging" };
    const t0 = 1_700_000_000_000;

    // Concurrent requests within limit
    const concurrent = await Promise.all([
      enforceReferralValidateRateLimit(env, "203.0.113.10", { maxRequests: 3, windowSeconds: 60, now: t0 }),
      enforceReferralValidateRateLimit(env, "203.0.113.10", { maxRequests: 3, windowSeconds: 60, now: t0 }),
      enforceReferralValidateRateLimit(env, "203.0.113.10", { maxRequests: 3, windowSeconds: 60, now: t0 }),
    ]);
    assert.deepEqual(
      concurrent.map((r) => r.count).sort(),
      [1, 2, 3]
    );

    // Exceeding limit throws RATE_LIMIT_EXCEEDED
    await assert.rejects(
      () => enforceReferralValidateRateLimit(env, "203.0.113.10", { maxRequests: 3, windowSeconds: 60, now: t0 }),
      /RATE_LIMIT_EXCEEDED/
    );

    // Expired window (next 60s bucket) succeeds
    const afterExpiry = await enforceReferralValidateRateLimit(env, "203.0.113.10", {
      maxRequests: 3,
      windowSeconds: 60,
      now: t0 + 60_000,
    });
    assert.equal(afterExpiry.mode, "kv");
    assert.equal(afterExpiry.count, 1);
  });

  test("3. Handles KV read/write failures and missing KV in production explicitly without leaking internals", async () => {
    await assert.rejects(
      () => enforceReferralValidateRateLimit({ RATE_LIMIT_KV: createMockKv({ failGet: true }) }, "1.2.3.4"),
      /RATE_LIMIT_BACKEND_ERROR/
    );
    await assert.rejects(
      () => enforceReferralValidateRateLimit({ RATE_LIMIT_KV: createMockKv({ failPut: true }) }, "1.2.3.4"),
      /RATE_LIMIT_BACKEND_ERROR/
    );
    await assert.rejects(
      () => enforceReferralValidateRateLimit({ ZANA_ENV: "production" }, "1.2.3.4"),
      /RATE_LIMIT_BACKEND_ERROR/
    );
  });

  test("4. Authenticated write limits use shared KV and fail closed in production", async () => {
    const kv = createMockKv();
    const env = { RATE_LIMIT_KV: kv, ZANA_ENV: "production" };
    const t0 = 1_700_000_000_000;
    await enforceAuthenticatedWriteRateLimit(env, "partner_register", "teacher-1", "203.0.113.5", { maxRequests: 2, windowSeconds: 60, now: t0 });
    await enforceAuthenticatedWriteRateLimit(env, "partner_register", "teacher-1", "203.0.113.5", { maxRequests: 2, windowSeconds: 60, now: t0 });
    await assert.rejects(() => enforceAuthenticatedWriteRateLimit(env, "partner_register", "teacher-1", "203.0.113.5", { maxRequests: 2, windowSeconds: 60, now: t0 }), /RATE_LIMIT_EXCEEDED/);
    await assert.rejects(() => enforceAuthenticatedWriteRateLimit({ ZANA_ENV: "production" }, "partner_register", "teacher-1", "203.0.113.5", { now: t0 }), /RATE_LIMIT_BACKEND_ERROR/);
    const local = await enforceAuthenticatedWriteRateLimit({}, "partner_register", "teacher-2", "203.0.113.5", { now: t0 });
    assert.equal(local.mode, "local-fallback");
  });

  test("5. Worker GET /api/referrals/validate preserves CORS headers on 429 and 503", async () => {
    const dbMock = {
      prepare() {
        return {
          bind() {
            return this;
          },
          async first() {
            return null;
          },
        };
      },
    };

    // 503 on KV read failure with CORS header preserved
    const failRes = await worker.fetch(
      new Request("https://zana.idggov.tech/api/referrals/validate?code=TEST12", {
        method: "GET",
        headers: { Origin: "https://zana.idggov.tech", "CF-Connecting-IP": "198.51.100.5" },
      }),
      {
        DB: dbMock,
        RATE_LIMIT_KV: createMockKv({ failGet: true }),
        ALLOWED_ORIGINS: "https://zana.idggov.tech",
        FIREBASE_PROJECT_ID: "gen-lang-client-0009572581",
      } as never
    );
    assert.equal(failRes.status, 503);
    assert.equal(failRes.headers.get("Access-Control-Allow-Origin"), "https://zana.idggov.tech");
    const failBody = await failRes.text();
    assert.ok(!failBody.includes("KV_READ_INTERNAL_SECRET_ERROR"), "Internal KV error must not leak");

    // 429 when KV limit exceeded
    const kv = createMockKv();
    const bucket = Math.floor(Date.now() / 60_000);
    kv.store.set(`ratelimit:ref_validate:198.51.100.6:${bucket}`, "30");
    const limitRes = await worker.fetch(
      new Request("https://zana.idggov.tech/api/referrals/validate?code=TEST12", {
        method: "GET",
        headers: { Origin: "https://zana.idggov.tech", "CF-Connecting-IP": "198.51.100.6" },
      }),
      {
        DB: dbMock,
        RATE_LIMIT_KV: kv,
        ALLOWED_ORIGINS: "https://zana.idggov.tech",
        FIREBASE_PROJECT_ID: "gen-lang-client-0009572581",
      } as never
    );
    assert.equal(limitRes.status, 429);
    assert.equal(limitRes.headers.get("Access-Control-Allow-Origin"), "https://zana.idggov.tech");
  });
});
