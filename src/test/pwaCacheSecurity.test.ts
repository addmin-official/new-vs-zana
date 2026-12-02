import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import { purgeObsoletePrivateApiCaches } from "../serviceWorker.ts";
import { logoutUser } from "../services/authService.ts";

interface RuntimeRule {
  urlPattern: RegExp;
  handler: string;
}

function loadRuntimeRulesFromViteConfig(): RuntimeRule[] {
  const source = readFileSync(resolve(process.cwd(), "vite.config.ts"), "utf8");
  assert.ok(
    !source.includes("api-responses-cache"),
    "vite.config.ts must not define api-responses-cache for broad /api/ caching"
  );

  const start = source.indexOf("runtimeCaching:");
  const end = source.indexOf("devOptions:", start);
  assert.ok(start !== -1 && end !== -1, "runtimeCaching block must exist in vite.config.ts");
  const block = source.slice(start, end);

  const ruleMatches = [...block.matchAll(/urlPattern:\s*(\/.*?\/[a-z]*),\s*\n\s*handler:\s*'([^']+)'/g)];
  assert.ok(ruleMatches.length >= 3, "Expected at least 3 runtimeCaching rules in vite.config.ts");

  return ruleMatches.map((m) => {
    const literal = m[1];
    const lastSlash = literal.lastIndexOf("/");
    const pattern = literal.slice(1, lastSlash);
    const flags = literal.slice(lastSlash + 1);
    return {
      urlPattern: new RegExp(pattern, flags),
      handler: m[2],
    };
  });
}

function resolveHandler(rules: RuntimeRule[], url: string): string | null {
  for (const rule of rules) {
    if (rule.urlPattern.test(url)) {
      return rule.handler;
    }
  }
  return null;
}

function createMockCacheStorage(initialNames: string[]) {
  const store = new Map<string, Map<string, string>>();
  for (const name of initialNames) {
    store.set(name, new Map([[`https://zana-ai.tech/cached/${name}`, "ok"]]));
  }
  return {
    store,
    cachesApi: {
      async delete(name: string): Promise<boolean> {
        return store.delete(name);
      },
      async keys(): Promise<string[]> {
        return [...store.keys()];
      },
      async has(name: string): Promise<boolean> {
        return store.has(name);
      },
    },
  };
}

test("PWA Runtime Cache Security - Private, auth, and personalized API endpoints must use NetworkOnly", () => {
  const rules = loadRuntimeRulesFromViteConfig();

  const sensitiveUrls = [
    "https://zana-ai.tech/api/auth/email/send-verification",
    "https://zana-ai.tech/api/auth/phone/send-otp",
    "https://zana-ai.tech/api/auth/phone/verify-otp",
    "https://zana-ai.tech/api/student/profile",
    "https://zana-ai.tech/api/student/onboard",
    "https://zana-ai.tech/api/trial/start",
    "https://zana-ai.tech/api/students/register",
    "https://zana-ai.tech/api/subscription/status",
    "https://zana-ai.tech/api/subscription/my-receipts",
    "https://zana-ai.tech/api/subscription/submit-receipt",
    "https://zana-ai.tech/api/learning/mastery",
    "https://zana-ai.tech/api/learning/mastery/chemistry",
    "https://zana-ai.tech/api/learning/recommendations",
    "https://zana-ai.tech/api/planning/today",
    "https://zana-ai.tech/api/planning/preferences",
    "https://zana-ai.tech/api/assessment/attempts/123",
    "https://zana-ai.tech/api/assessment/questions",
    "https://zana-ai.tech/api/chat",
    "https://zana-ai.tech/api/feedback",
    "https://zana-ai.tech/api/partners/me",
    "https://zana-ai.tech/api/referrals/my-attribution",
    "https://zana-ai.tech/api/notifications",
    "https://zana-ai.tech/api/study-rooms/room-1",
    "https://zana-ai.tech/api/study/plan",
    "https://zana-ai.tech/api/users",
    "https://zana-ai.tech/api/admin/users",
    "https://zana-ai.tech/api/admin/subscriptions",
    "https://zana-ai.tech/api/internal/telemetry",
    "https://zana-ai.tech/api/curriculum/pages",
    "https://zana-ai.tech/api/curriculum/pages?subject=chemistry",
    "https://zana-ai.tech/api/student/avatar.png",
  ];

  for (const url of sensitiveUrls) {
    const handler = resolveHandler(rules, url);
    assert.equal(
      handler,
      "NetworkOnly",
      `Expected sensitive endpoint ${url} to resolve to NetworkOnly, got ${handler}`
    );
  }
});

test("PWA Runtime Cache Security - Public curriculum outline and textbook images remain CacheFirst", () => {
  const rules = loadRuntimeRulesFromViteConfig();

  assert.equal(
    resolveHandler(rules, "https://zana-ai.tech/api/curriculum/chemistry/12/outline"),
    "CacheFirst"
  );
  assert.equal(
    resolveHandler(rules, "https://zana-ai.tech/books/chemistry_highres.png"),
    "CacheFirst"
  );
  assert.equal(
    resolveHandler(rules, "https://zana-ai.tech/books/physics.webp"),
    "CacheFirst"
  );
});

test("Legacy SW Cache Cleanup - Service Worker activation deletes api-responses-cache only and is idempotent", async () => {
  const swCleanupCode = readFileSync(resolve(process.cwd(), "public/sw-legacy-cleanup.js"), "utf8");
  const { store, cachesApi } = createMockCacheStorage([
    "api-responses-cache",
    "static-assets-cache",
    "curriculum-cache",
    "workbox-precache-v2-https://zana-ai.tech/",
    "unrelated-browser-cache",
  ]);

  const listeners = new Map<string, (event: { waitUntil: (p: Promise<unknown>) => void }) => void>();
  const sandbox = {
    caches: cachesApi,
    self: {
      addEventListener(type: string, fn: (event: { waitUntil: (p: Promise<unknown>) => void }) => void) {
        listeners.set(type, fn);
      },
    },
  };

  vm.runInNewContext(swCleanupCode, sandbox);
  const activateHandler = listeners.get("activate");
  assert.ok(activateHandler, "sw-legacy-cleanup.js must register an activate event listener");

  const waitPromises: Promise<unknown>[] = [];
  activateHandler({
    waitUntil(p: Promise<unknown>) {
      waitPromises.push(p);
    },
  });
  await Promise.all(waitPromises);

  // Legacy private API cache must be removed
  assert.equal(store.has("api-responses-cache"), false);
  // Legitimate and unrelated caches must be preserved
  assert.equal(store.has("static-assets-cache"), true);
  assert.equal(store.has("curriculum-cache"), true);
  assert.equal(store.has("workbox-precache-v2-https://zana-ai.tech/"), true);
  assert.equal(store.has("unrelated-browser-cache"), true);

  // Idempotent second activation run
  const waitPromises2: Promise<unknown>[] = [];
  activateHandler({
    waitUntil(p: Promise<unknown>) {
      waitPromises2.push(p);
    },
  });
  await Promise.all(waitPromises2);
  assert.equal(store.has("static-assets-cache"), true);
  assert.equal(store.has("curriculum-cache"), true);
  assert.equal(store.has("unrelated-browser-cache"), true);
});

test("Legacy SW Cache Cleanup - purgeObsoletePrivateApiCaches is selective and resilient to errors", async () => {
  const originalCaches = (globalThis as { caches?: unknown }).caches;
  try {
    const { store, cachesApi } = createMockCacheStorage([
      "api-responses-cache",
      "static-assets-cache",
      "curriculum-cache",
      "other-cache",
    ]);
    (globalThis as { caches?: unknown }).caches = cachesApi;

    const firstDeleted = await purgeObsoletePrivateApiCaches();
    assert.deepEqual(firstDeleted, ["api-responses-cache"]);
    assert.equal(store.has("api-responses-cache"), false);
    assert.equal(store.has("static-assets-cache"), true);
    assert.equal(store.has("curriculum-cache"), true);
    assert.equal(store.has("other-cache"), true);

    const secondDeleted = await purgeObsoletePrivateApiCaches();
    assert.deepEqual(secondDeleted, []);

    // Non-blocking on CacheStorage failure
    (globalThis as { caches?: unknown }).caches = {
      async delete() {
        throw new Error("Simulated CacheStorage failure");
      },
    };
    const onError = await purgeObsoletePrivateApiCaches();
    assert.deepEqual(onError, []);
  } finally {
    (globalThis as { caches?: unknown }).caches = originalCaches;
  }
});

test("Account Switching & Logout - logoutUser purges User A API caches while preserving static assets", async () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const originalLocalStorage = (globalThis as { localStorage?: unknown }).localStorage;
  const originalCaches = (globalThis as { caches?: unknown }).caches;

  try {
    const lsProto = {
      getItem(this: Record<string, string>, k: string) {
        return Object.prototype.hasOwnProperty.call(this, k) ? this[k] : null;
      },
      setItem(this: Record<string, string>, k: string, v: string) {
        this[k] = String(v);
      },
      removeItem(this: Record<string, string>, k: string) {
        delete this[k];
      },
      clear(this: Record<string, string>) {
        for (const k of Object.keys(this)) delete this[k];
      },
    };
    const mockLocalStorage = Object.assign(Object.create(lsProto) as Record<string, string>, {
      zana_user_role: "student",
      zana_mastery_userA: '{"math":90}',
      unrelated_pref: "keep",
    });

    const { store, cachesApi } = createMockCacheStorage([
      "api-responses-cache",
      "curriculum-cache",
      "static-assets-cache",
      "unrelated-app-cache",
    ]);

    (globalThis as { window?: unknown }).window = {};
    (globalThis as { localStorage?: unknown }).localStorage = mockLocalStorage;
    (globalThis as { caches?: unknown }).caches = cachesApi;

    await logoutUser();

    // User A's API caches and auth/student localStorage keys are cleared before User B logs in
    assert.equal(store.has("api-responses-cache"), false);
    assert.equal(store.has("curriculum-cache"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(mockLocalStorage, "zana_user_role"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(mockLocalStorage, "zana_mastery_userA"), false);

    // Static assets and unrelated caches/storage remain intact
    assert.equal(store.has("static-assets-cache"), true);
    assert.equal(store.has("unrelated-app-cache"), true);
    assert.equal(mockLocalStorage.unrelated_pref, "keep");
  } finally {
    (globalThis as { window?: unknown }).window = originalWindow;
    (globalThis as { localStorage?: unknown }).localStorage = originalLocalStorage;
    (globalThis as { caches?: unknown }).caches = originalCaches;
  }
});
