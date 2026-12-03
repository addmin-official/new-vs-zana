import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

const distDir = resolve(process.cwd(), "dist/client");
const swPath = resolve(distDir, "sw.js");

if (!existsSync(swPath)) {
  fail(`Missing generated service worker: ${swPath}. Run "npm run build" before "npm run verify:pwa".`);
}

if (existsSync(resolve(distDir, "stats.html")) || existsSync(resolve(distDir, "bundle-stats.html"))) {
  fail("Bundle-analysis output must not be emitted inside dist/client/. Move visualizer output outside dist/client/.");
}

const swSource = readFileSync(swPath, "utf8");
if (swSource.includes("api-responses-cache")) {
  fail('Generated service worker must not define broad "api-responses-cache" runtime caching.');
}

/**
 * Execute the generated AMD-style Workbox sw.js bundle in an isolated VM context
 * to inspect the exact precache manifest, navigation fallback, and ordered routes.
 */
function inspectGeneratedSw(source) {
  const precacheEntries = [];
  const routes = [];
  const importedScripts = [];
  let navigationFallbackUrl = null;

  class StrategyBase {
    constructor(strategyName, options = {}) {
      this.strategyName = strategyName;
      this.options = options;
      this.cacheName = options.cacheName || null;
      this.plugins = options.plugins || [];
    }
  }

  class MockNavigationRoute {
    constructor(handler) {
      this.handler = handler;
    }
  }

  const workboxMock = {
    skipWaiting() {},
    clientsClaim() {},
    cleanupOutdatedCaches() {},
    precacheAndRoute(entries) {
      if (Array.isArray(entries)) {
        precacheEntries.push(...entries);
      }
    },
    createHandlerBoundToURL(url) {
      navigationFallbackUrl = url;
      return { boundUrl: url };
    },
    NavigationRoute: MockNavigationRoute,
    registerRoute(matcher, handler, method = "GET") {
      if (matcher instanceof MockNavigationRoute) {
        routes.push({ matcher, handler, method, isNavigation: true });
        return;
      }
      routes.push({ matcher, handler, method, isNavigation: false });
    },
    CacheFirst: class CacheFirst extends StrategyBase {
      constructor(options) {
        super("CacheFirst", options);
      }
    },
    NetworkOnly: class NetworkOnly extends StrategyBase {
      constructor(options) {
        super("NetworkOnly", options);
      }
    },
    NetworkFirst: class NetworkFirst extends StrategyBase {
      constructor(options) {
        super("NetworkFirst", options);
      }
    },
    StaleWhileRevalidate: class StaleWhileRevalidate extends StrategyBase {
      constructor(options) {
        super("StaleWhileRevalidate", options);
      }
    },
    ExpirationPlugin: class ExpirationPlugin {
      constructor(config) {
        this.type = "ExpirationPlugin";
        this.config = config;
      }
    },
    CacheableResponsePlugin: class CacheableResponsePlugin {
      constructor(config) {
        this.type = "CacheableResponsePlugin";
        this.config = config;
      }
    },
  };

  const selfMock = {
    skipWaiting() {},
    addEventListener() {},
    location: { href: "https://zana-ai.tech/sw.js" },
  };

  const sandbox = {
    self: selfMock,
    location: selfMock.location,
    URL,
    importScripts(...scripts) {
      importedScripts.push(...scripts);
    },
    define(deps, factory) {
      if (!Array.isArray(deps) || deps.length !== 1) {
        throw new Error(`Unexpected define() dependency signature in sw.js: ${JSON.stringify(deps)}`);
      }
      factory(workboxMock);
    },
  };

  vm.runInNewContext(source, sandbox, { filename: "dist/client/sw.js" });
  return { precacheEntries, routes, importedScripts, navigationFallbackUrl };
}

function resolveFirstMatchingRoute(routes, url) {
  for (const route of routes) {
    if (route.isNavigation) continue;
    if (route.method !== "GET") {
      fail(`Unexpected non-GET runtime route method "${route.method}" in sw.js.`);
    }
    if (!route.matcher || typeof route.matcher.test !== "function") {
      fail("Unsupported non-RegExp runtime route matcher in sw.js; explicit matcher audit required.");
    }
    if (route.matcher.test(url)) {
      return route;
    }
  }
  return null;
}

const { precacheEntries, routes, importedScripts, navigationFallbackUrl } = inspectGeneratedSw(swSource);
const urls = precacheEntries.map((entry) => entry.url);

if (urls.length === 0) {
  fail("Workbox precache manifest is empty (0 entries). Check VitePWA/Workbox globbing and overrides.");
}

if (urls.length < 15) {
  fail(`Workbox precache manifest is unexpectedly small (${urls.length} entries; expected >= 15 app-shell assets).`);
}

if (navigationFallbackUrl !== "index.html") {
  fail(`Expected NavigationRoute fallback to "index.html", got ${JSON.stringify(navigationFallbackUrl)}.`);
}

if (!urls.includes("index.html")) {
  fail('Workbox precache manifest is missing essential "index.html" entry.');
}

if (!urls.some((u) => /^assets\/index-[^/]+\.js$/.test(u))) {
  fail("Workbox precache manifest is missing main application JS entry bundle (assets/index-*.js).");
}

if (!urls.some((u) => /^assets\/index-[^/]+\.css$/.test(u))) {
  fail("Workbox precache manifest is missing application CSS bundle (assets/index-*.css).");
}

if (!urls.some((u) => /^icons\/icon-\d+x\d+\.png$/.test(u))) {
  fail("Workbox precache manifest is missing PWA icon assets (icons/icon-*.png).");
}

const leakedBooks = urls.filter((u) => u.startsWith("books/") || u.includes("/books/"));
if (leakedBooks.length > 0) {
  fail(`Large books/* assets must not be precached on install (${leakedBooks.length} found, e.g. ${leakedBooks[0]}).`);
}

const leakedAnalysis = urls.filter((u) => /(?:^|\/)(?:stats|bundle-stats)\.html$/i.test(u));
if (leakedAnalysis.length > 0) {
  fail(`Bundle-analysis files must not be precached (${leakedAnalysis.join(", ")}).`);
}

const leakedApi = urls.filter((u) => /(?:^|\/)api(?:\/|$)/i.test(u));
if (leakedApi.length > 0) {
  fail(`API paths must never be included in precache manifest (${leakedApi.join(", ")}).`);
}

let totalBytes = 0;
for (const entry of precacheEntries) {
  const filePath = resolve(distDir, entry.url);
  if (!existsSync(filePath)) {
    fail(`Precache entry "${entry.url}" does not exist on disk at ${filePath}.`);
  }
  totalBytes += statSync(filePath).size;
}

const maxExpectedPrecacheBytes = 10 * 1024 * 1024;
if (totalBytes > maxExpectedPrecacheBytes) {
  fail(`Precache manifest total size (${totalBytes} bytes) exceeds 10 MiB threshold; verify large assets are excluded.`);
}

const sensitiveApiUrls = [
  "https://zana-ai.tech/api/auth/login",
  "https://zana-ai.tech/api/auth/email/send-verification",
  "https://zana-ai.tech/api/auth/phone/send-otp",
  "https://zana-ai.tech/api/auth/avatar.png",
  "https://zana-ai.tech/api/student/profile",
  "https://zana-ai.tech/api/student/onboard",
  "https://zana-ai.tech/api/admin/users",
  "https://zana-ai.tech/api/admin/stats",
  "https://zana-ai.tech/api/subscription/status",
  "https://zana-ai.tech/api/subscription/my-receipts",
  "https://zana-ai.tech/api/chat",
  "https://zana-ai.tech/api/chat/stream",
  "https://zana-ai.tech/api/curriculum/pages",
  "https://zana-ai.tech/api/learning/mastery",
  "https://zana-ai.tech/api/planning/today",
  "https://zana-ai.tech/api/health",
  "https://zana-ai.tech/api/health/deep",
];

for (const url of sensitiveApiUrls) {
  const matched = resolveFirstMatchingRoute(routes, url);
  if (!matched || matched.handler?.strategyName !== "NetworkOnly") {
    fail(
      `Runtime caching security check failed for "${url}": expected NetworkOnly, got ${matched?.handler?.strategyName || "unmatched"}.`
    );
  }
}

const publicOutlineUrl = "https://zana-ai.tech/api/curriculum/chemistry/12/outline";
const outlineMatch = resolveFirstMatchingRoute(routes, publicOutlineUrl);
if (
  !outlineMatch ||
  outlineMatch.handler?.strategyName !== "CacheFirst" ||
  outlineMatch.handler?.cacheName !== "curriculum-cache"
) {
  fail(`Public curriculum outline "${publicOutlineUrl}" must use CacheFirst (curriculum-cache).`);
}

const cacheablePlugin = outlineMatch.handler.plugins.find((p) => p?.type === "CacheableResponsePlugin");
if (!cacheablePlugin || JSON.stringify(cacheablePlugin.config?.statuses) !== "[200]") {
  fail(`curriculum-cache must restrict cacheableResponse.statuses to [200] (got ${JSON.stringify(cacheablePlugin?.config?.statuses)}).`);
}

const bookAssetUrl = "https://zana-ai.tech/books/chemistry.webp";
const bookMatch = resolveFirstMatchingRoute(routes, bookAssetUrl);
if (!bookMatch || bookMatch.handler?.strategyName !== "CacheFirst" || bookMatch.handler?.cacheName !== "static-assets-cache") {
  fail(`On-demand textbook image "${bookAssetUrl}" must use CacheFirst (static-assets-cache).`);
}

if (!importedScripts.includes("/sw-legacy-cleanup.js")) {
  fail('Generated sw.js must import "/sw-legacy-cleanup.js" via importScripts() for legacy cache cleanup.');
}

const cleanupScriptPath = resolve(distDir, "sw-legacy-cleanup.js");
if (!existsSync(cleanupScriptPath)) {
  fail(`Missing legacy cleanup script in build output: ${cleanupScriptPath}.`);
}

if (urls.some((u) => u.endsWith("sw-legacy-cleanup.js"))) {
  fail("sw-legacy-cleanup.js must be loaded via importScripts() only and excluded from Workbox precache.");
}

async function verifyLegacyCleanupBehavior() {
  const store = new Map([
    [
      "api-responses-cache",
      new Map([["https://zana-ai.tech/api/curriculum/pages", { status: 200, type: "basic" }]]),
    ],
    [
      "curriculum-cache",
      new Map([
        ["https://zana-ai.tech/api/curriculum/pages", { status: 200, type: "basic" }],
        ["https://zana-ai.tech/api/curriculum/math/12/outline", { status: 0, type: "opaque" }],
        ["https://zana-ai.tech/api/curriculum/chemistry/12/outline", { status: 200, type: "basic" }],
      ]),
    ],
    [
      "static-assets-cache",
      new Map([["https://zana-ai.tech/books/chemistry.webp", { status: 200, type: "basic" }]]),
    ],
    [
      "workbox-precache-v2-https://zana-ai.tech/",
      new Map([["https://zana-ai.tech/index.html", { status: 200, type: "basic" }]]),
    ],
  ]);

  const cachesMock = {
    async keys() {
      return [...store.keys()];
    },
    async delete(name) {
      return store.delete(name);
    },
    async open(name) {
      if (!store.has(name)) {
        store.set(name, new Map());
      }
      const bucket = store.get(name);
      return {
        async keys() {
          return [...bucket.keys()].map((url) => ({ url }));
        },
        async match(req) {
          const url = typeof req === "string" ? req : req.url;
          return bucket.get(url);
        },
        async delete(req) {
          const url = typeof req === "string" ? req : req.url;
          return bucket.delete(url);
        },
      };
    },
  };

  let activateHandler = null;
  const cleanupSandbox = {
    caches: cachesMock,
    self: {
      addEventListener(type, listener) {
        if (type === "activate") {
          activateHandler = listener;
        }
      },
    },
  };

  const cleanupSource = readFileSync(cleanupScriptPath, "utf8");
  vm.runInNewContext(cleanupSource, cleanupSandbox, { filename: "dist/client/sw-legacy-cleanup.js" });

  if (typeof activateHandler !== "function") {
    fail("sw-legacy-cleanup.js did not register an activate event listener.");
  }

  let waitUntilPromise = null;
  activateHandler({
    waitUntil(promise) {
      waitUntilPromise = promise;
    },
  });
  await waitUntilPromise;

  if (store.has("api-responses-cache")) {
    fail("sw-legacy-cleanup.js failed to delete legacy api-responses-cache on activate.");
  }
  const currBucket = store.get("curriculum-cache");
  if (
    !currBucket ||
    currBucket.has("https://zana-ai.tech/api/curriculum/pages") ||
    currBucket.has("https://zana-ai.tech/api/curriculum/math/12/outline") ||
    !currBucket.has("https://zana-ai.tech/api/curriculum/chemistry/12/outline")
  ) {
    fail("sw-legacy-cleanup.js failed to scrub invalid curriculum-cache entries while preserving valid 200 /outline entries.");
  }
  if (!store.has("static-assets-cache") || !store.has("workbox-precache-v2-https://zana-ai.tech/")) {
    fail("sw-legacy-cleanup.js unexpectedly removed static-assets-cache or workbox-precache-v2-* during activate.");
  }
}

await verifyLegacyCleanupBehavior();

console.log(
  `PWA verification passed: ${urls.length} precache entries (${totalBytes} bytes), NavigationRoute->${navigationFallbackUrl}, ${sensitiveApiUrls.length} sensitive API routes enforced as NetworkOnly, legacy cache cleanup verified.`
);
