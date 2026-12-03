import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";

interface RuntimeRule {
  urlPattern: RegExp;
  handler: string;
}

interface MockCachedResponse {
  status: number;
  type: string;
}

function createMockSwEnvironment(initialCaches: Record<string, Record<string, MockCachedResponse>>) {
  const store = new Map<string, Map<string, MockCachedResponse>>();
  for (const [cacheName, entries] of Object.entries(initialCaches)) {
    store.set(cacheName, new Map(Object.entries(entries)));
  }

  const cachesMock = {
    async keys(): Promise<string[]> {
      return [...store.keys()];
    },
    async delete(name: string): Promise<boolean> {
      return store.delete(name);
    },
    async open(name: string) {
      if (!store.has(name)) {
        store.set(name, new Map());
      }
      const bucket = store.get(name)!;
      return {
        async keys() {
          return [...bucket.keys()].map((url) => ({ url }));
        },
        async match(req: string | { url: string }) {
          const url = typeof req === "string" ? req : req.url;
          return bucket.get(url);
        },
        async delete(req: string | { url: string }) {
          const url = typeof req === "string" ? req : req.url;
          return bucket.delete(url);
        },
      };
    },
  };

  let activateListener: ((event: { waitUntil: (promise: Promise<unknown>) => void }) => void) | null = null;
  const selfMock = {
    addEventListener(
      type: string,
      listener: (event: { waitUntil: (promise: Promise<unknown>) => void }) => void
    ) {
      if (type === "activate") {
        activateListener = listener;
      }
    },
  };

  const cleanupSource = readFileSync(resolve(process.cwd(), "public/sw-legacy-cleanup.js"), "utf8");
  vm.runInNewContext(cleanupSource, { caches: cachesMock, self: selfMock });

  async function runActivate(): Promise<void> {
    expect(activateListener).not.toBeNull();
    let pending: Promise<unknown> | null = null;
    activateListener!({
      waitUntil(promise: Promise<unknown>) {
        pending = promise;
      },
    });
    expect(pending).not.toBeNull();
    await pending;
  }

  return { store, runActivate };
}

function readViteConfigSource(): string {
  return readFileSync(resolve(process.cwd(), "vite.config.ts"), "utf8");
}

function loadRuntimeRulesFromViteConfig(source: string): RuntimeRule[] {
  const start = source.indexOf("runtimeCaching:");
  const end = source.indexOf("devOptions:", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);

  const block = source.slice(start, end);
  const ruleMatches = [
    ...block.matchAll(/urlPattern:\s*(\/.*?\/[a-z]*),\s*\n\s*handler:\s*'([^']+)'/g),
  ];
  expect(ruleMatches.length).toBeGreaterThanOrEqual(3);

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

describe("PWA Precache Scope & Runtime Cache Security", () => {
  it("excludes nonessential textbook collections, cleanup script, and bundle-analysis output from precache", () => {
    const source = readViteConfigSource();
    expect(source).toContain("'books/**'");
    expect(source).toContain("'sw-legacy-cleanup.js'");
    expect(source).toContain("importScripts: ['/sw-legacy-cleanup.js']");
    expect(source).toContain("'stats.html'");
    expect(source).toContain("'bundle-stats.html'");
    expect(source).not.toContain("filename: 'dist/client/stats.html'");
    expect(source).toContain("filename: 'coverage/bundle-stats.html'");
  });

  it("removes broad api-responses-cache and restricts statuses to [200]", () => {
    const source = readViteConfigSource();
    expect(source).not.toContain("api-responses-cache");
    expect(source).not.toContain("statuses: [0, 200]");
    expect(source).not.toContain("StaleWhileRevalidate");
    expect(source).not.toContain("NetworkFirst");
  });

  it("enforces NetworkOnly (never cached) on all sensitive, authenticated, and private API routes", () => {
    const rules = loadRuntimeRulesFromViteConfig(readViteConfigSource());

    const neverCacheUrls = [
      "https://zana-ai.tech/api/auth/login",
      "https://zana-ai.tech/api/auth/email/send-verification",
      "https://zana-ai.tech/api/auth/phone/send-otp",
      "https://zana-ai.tech/api/auth/phone/verify-otp",
      "https://zana-ai.tech/api/auth/avatar.png",
      "https://zana-ai.tech/api/student/profile",
      "https://zana-ai.tech/api/student/onboard",
      "https://zana-ai.tech/api/students/register",
      "https://zana-ai.tech/api/admin/users",
      "https://zana-ai.tech/api/admin/stats",
      "https://zana-ai.tech/api/admin/teachers/invite",
      "https://zana-ai.tech/api/subscription/status",
      "https://zana-ai.tech/api/subscription/my-receipts",
      "https://zana-ai.tech/api/subscription/submit-receipt",
      "https://zana-ai.tech/api/chat",
      "https://zana-ai.tech/api/chat/stream",
      "https://zana-ai.tech/api/chat/history",
      "https://zana-ai.tech/api/curriculum/pages",
      "https://zana-ai.tech/api/curriculum/search?q=test",
      "https://zana-ai.tech/api/curriculum/chemistry/12/outline/private",
      "https://zana-ai.tech/api/learning/mastery",
      "https://zana-ai.tech/api/planning/today",
      "https://zana-ai.tech/api/assessment/attempts/123",
      "https://zana-ai.tech/api/notifications",
      "https://zana-ai.tech/api/health",
      "https://zana-ai.tech/api/health/deep",
      "https://zana-ai.tech/api/health/curriculum",
    ];

    for (const url of neverCacheUrls) {
      expect(resolveHandler(rules, url), `Expected NetworkOnly for ${url}`).toBe("NetworkOnly");
    }
  });

  it("allows CacheFirst only for explicitly public curriculum outline GETs and static media assets", () => {
    const rules = loadRuntimeRulesFromViteConfig(readViteConfigSource());

    expect(
      resolveHandler(rules, "https://zana-ai.tech/api/curriculum/chemistry/12/outline")
    ).toBe("CacheFirst");
    expect(
      resolveHandler(rules, "https://zana-ai.tech/api/curriculum/physics/10/outline")
    ).toBe("CacheFirst");
    expect(resolveHandler(rules, "https://zana-ai.tech/books/chemistry.webp")).toBe("CacheFirst");
    expect(resolveHandler(rules, "https://zana-ai.tech/icons/icon-192x192.png")).toBe("CacheFirst");
  });

  it("deletes legacy api-responses-cache and scrubs tainted curriculum-cache entries during activate while preserving precache and static caches", async () => {
    const { store, runActivate } = createMockSwEnvironment({
      "api-responses-cache": {
        "https://zana-ai.tech/api/curriculum/pages": { status: 200, type: "basic" },
        "https://zana-ai.tech/api/health": { status: 200, type: "basic" },
      },
      "curriculum-cache": {
        "https://zana-ai.tech/api/curriculum/pages": { status: 200, type: "basic" },
        "https://zana-ai.tech/api/curriculum/search?q=bio": { status: 200, type: "basic" },
        "https://zana-ai.tech/api/curriculum/math/12/outline": { status: 0, type: "opaque" },
        "https://zana-ai.tech/api/curriculum/chemistry/12/outline": { status: 200, type: "basic" },
      },
      "static-assets-cache": {
        "https://zana-ai.tech/books/chemistry.webp": { status: 200, type: "basic" },
      },
      "workbox-precache-v2-https://zana-ai.tech/": {
        "https://zana-ai.tech/index.html": { status: 200, type: "basic" },
      },
      "zana-unrelated-cache": {
        "https://zana-ai.tech/offline-note": { status: 200, type: "basic" },
      },
    });

    await runActivate();

    expect(store.has("api-responses-cache")).toBe(false);
    expect(store.has("curriculum-cache")).toBe(true);
    expect(store.get("curriculum-cache")!.has("https://zana-ai.tech/api/curriculum/pages")).toBe(false);
    expect(store.get("curriculum-cache")!.has("https://zana-ai.tech/api/curriculum/search?q=bio")).toBe(false);
    expect(store.get("curriculum-cache")!.has("https://zana-ai.tech/api/curriculum/math/12/outline")).toBe(false);
    expect(store.get("curriculum-cache")!.has("https://zana-ai.tech/api/curriculum/chemistry/12/outline")).toBe(true);

    expect(store.has("static-assets-cache")).toBe(true);
    expect(store.has("workbox-precache-v2-https://zana-ai.tech/")).toBe(true);
    expect(store.has("zana-unrelated-cache")).toBe(true);
  });

  it("removes curriculum-cache completely if only legacy entries existed and does not create it when absent", async () => {
    const taintedOnly = createMockSwEnvironment({
      "api-responses-cache": {
        "https://zana-ai.tech/api/health": { status: 200, type: "basic" },
      },
      "curriculum-cache": {
        "https://zana-ai.tech/api/curriculum/pages": { status: 200, type: "basic" },
      },
      "workbox-precache-v2-https://zana-ai.tech/": {
        "https://zana-ai.tech/index.html": { status: 200, type: "basic" },
      },
    });

    await taintedOnly.runActivate();
    expect(taintedOnly.store.has("api-responses-cache")).toBe(false);
    expect(taintedOnly.store.has("curriculum-cache")).toBe(false);
    expect(taintedOnly.store.has("workbox-precache-v2-https://zana-ai.tech/")).toBe(true);

    const cleanInstall = createMockSwEnvironment({
      "workbox-precache-v2-https://zana-ai.tech/": {
        "https://zana-ai.tech/index.html": { status: 200, type: "basic" },
      },
    });

    await cleanInstall.runActivate();
    expect(cleanInstall.store.has("curriculum-cache")).toBe(false);
    expect(cleanInstall.store.has("api-responses-cache")).toBe(false);
  });

  it("never rejects activate event if Cache Storage throws during legacy cleanup", async () => {
    let activateListener: ((event: { waitUntil: (promise: Promise<unknown>) => void }) => void) | null = null;
    const failingCaches = {
      async keys() {
        throw new Error("CacheStorage unavailable");
      },
      async delete() {
        throw new Error("Delete blocked");
      },
    };
    const cleanupSource = readFileSync(resolve(process.cwd(), "public/sw-legacy-cleanup.js"), "utf8");
    vm.runInNewContext(cleanupSource, {
      caches: failingCaches,
      self: {
        addEventListener(
          type: string,
          listener: (event: { waitUntil: (promise: Promise<unknown>) => void }) => void
        ) {
          if (type === "activate") activateListener = listener;
        },
      },
    });

    expect(activateListener).not.toBeNull();
    let pending: Promise<unknown> | null = null;
    activateListener!({
      waitUntil(p: Promise<unknown>) {
        pending = p;
      },
    });
    await expect(pending).resolves.toBeDefined();
  });
});
