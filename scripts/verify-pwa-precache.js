import { existsSync, readFileSync } from "node:fs";

const swPath = "dist/client/sw.js";
if (!existsSync(swPath)) {
  console.error(`::error::Missing generated service worker: ${swPath}`);
  process.exit(1);
}

const sw = readFileSync(swPath, "utf8");
const urls = [...sw.matchAll(/url:"([^"]+)"/g)].map((m) => m[1]);

if (urls.length < 15) {
  console.error(`::error::Workbox precache manifest is unexpectedly small (${urls.length} entries).`);
  process.exit(1);
}

if (!urls.includes("index.html")) {
  console.error("::error::Workbox precache manifest is missing index.html.");
  process.exit(1);
}

const leakedBooks = urls.filter((u) => u.startsWith("books/"));
if (leakedBooks.length > 0) {
  console.error(`::error::Large books/* assets should use runtime CacheFirst, not precache (${leakedBooks.length} found).`);
  process.exit(1);
}

if (urls.includes("stats.html")) {
  console.error("::error::Internal bundle visualizer stats.html must not be precached.");
  process.exit(1);
}

console.log(`PWA precache verification passed: ${urls.length} essential app-shell entries in ${swPath}.`);
