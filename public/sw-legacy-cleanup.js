// ZANA Legacy Private API Cache Cleanup (Phase 3B.2)
// Executed inside the Service Worker on activation; idempotent and non-blocking.
// Deletes ONLY explicitly identified obsolete private API caches while preserving
// static-assets-cache, curriculum-cache, workbox-precache-*, and unrelated caches.

const OBSOLETE_PRIVATE_API_CACHES = ["api-responses-cache"];

async function purgeObsoletePrivateApiCaches() {
  if (typeof caches === "undefined") return [];
  const deleted = [];
  for (const cacheName of OBSOLETE_PRIVATE_API_CACHES) {
    try {
      const removed = await caches.delete(cacheName);
      if (removed) deleted.push(cacheName);
    } catch {
      // Non-fatal: never block Service Worker activation
    }
  }
  return deleted;
}

if (typeof self !== "undefined" && typeof self.addEventListener === "function") {
  self.addEventListener("activate", (event) => {
    event.waitUntil(purgeObsoletePrivateApiCaches());
  });
}
