// ZANA Legacy Service Worker Runtime Cache Cleanup
// Loaded via Workbox importScripts() inside the generated sw.js.
// Executed during Service Worker "activate"; idempotent and non-blocking so
// activation, clients.claim(), and offline precache behavior are never disrupted.

const OBSOLETE_API_CACHES = ["api-responses-cache"];
const CURRICULUM_CACHE_NAME = "curriculum-cache";
const PUBLIC_CURRICULUM_OUTLINE_PATTERN =
  /^https?:\/\/.*\/api\/curriculum\/[^/]+\/[^/]+\/outline$/i;

async function scrubLegacyCurriculumCache() {
  if (typeof caches === "undefined") return;
  try {
    const cacheKeys = await caches.keys();
    if (!cacheKeys.includes(CURRICULUM_CACHE_NAME)) return;

    const cache = await caches.open(CURRICULUM_CACHE_NAME);
    const requests = await cache.keys();

    for (const req of requests) {
      const url = typeof req === "string" ? req : req && req.url ? req.url : "";
      const isPublicOutline = PUBLIC_CURRICULUM_OUTLINE_PATTERN.test(url);
      if (!isPublicOutline) {
        await cache.delete(req);
        continue;
      }

      const cachedResponse = await cache.match(req);
      const isValid200Response =
        Boolean(cachedResponse) &&
        cachedResponse.status === 200 &&
        cachedResponse.type !== "opaque";

      if (!isValid200Response) {
        await cache.delete(req);
      }
    }

    const remaining = await cache.keys();
    if (remaining.length === 0) {
      await caches.delete(CURRICULUM_CACHE_NAME);
    }
  } catch {
    // Non-fatal: never block Service Worker activation or clients.claim()
  }
}

async function purgeLegacyRuntimeCaches() {
  if (typeof caches === "undefined") return [];
  const deleted = [];

  for (const cacheName of OBSOLETE_API_CACHES) {
    try {
      const removed = await caches.delete(cacheName);
      if (removed) deleted.push(cacheName);
    } catch {
      // Non-fatal: never block Service Worker activation
    }
  }

  await scrubLegacyCurriculumCache();
  return deleted;
}

if (typeof self !== "undefined" && typeof self.addEventListener === "function") {
  self.addEventListener("activate", (event) => {
    if (event && typeof event.waitUntil === "function") {
      event.waitUntil(purgeLegacyRuntimeCaches());
    }
  });
}
