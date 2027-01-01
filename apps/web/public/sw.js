// Vessel documents are private. Save only the dedicated, public reading
// editions, fetched without query strings, credentials or browser headers.
const prefix = "flatline-reading-";
const version = prefix + "1";
const fallback = "/offline.html";
const recovery = "/docs/payment-recovery";

async function publicHtml(url) {
  const response = await fetch(url, { credentials: "omit", redirect: "error", cache: "no-cache" });
  const policy = response.headers.get("cache-control") || "";
  if (response.status !== 200 || response.redirected ||
    !response.headers.get("content-type")?.startsWith("text/html") ||
    !/\bpublic\b/i.test(policy) || /private|no-store/i.test(policy)) {
    throw new Error("Offline copy unavailable");
  }
  return response;
}

async function saveGuide(path) {
  const cache = await caches.open(version);
  await cache.put(path, await publicHtml("/reading" + path));
  const others = (await cache.keys()).filter(({ url }) => ![fallback, recovery].includes(new URL(url).pathname));
  for (const old of others.slice(0, -32)) await cache.delete(old);
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    // Both documents must be available before replacing a working installation.
    const [notice, guide] = await Promise.all([publicHtml(fallback), publicHtml("/reading" + recovery)]);
    const cache = await caches.open(version);
    await Promise.all([cache.put(fallback, notice), cache.put(recovery, guide)]);
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== version) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

async function offline(guide) {
  const cache = await caches.open(version);
  const saved = guide && await cache.match(guide);
  return saved || await cache.match(fallback) || Response.error();
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.mode !== "navigate" || request.method !== "GET" || request.headers.has("range")) return;
  const { origin, pathname, search } = new URL(request.url);
  if (origin !== self.location.origin ||
    !/^\/(?:$|(?:docs|why|performance|academy|statecharts|battlefield|console|reliability|sponsor|search|lab|replay)(?:\/|$))/.test(pathname)) return;

  const guide = !search && /^\/docs(?:\/[a-z0-9-]+)*$/.test(pathname) && pathname;
  const network = fetch(request);
  if (guide) {
    // Never delay an online navigation for a background reading copy.
    event.waitUntil(network.then((response) => {
      if (response.ok && !response.redirected) return saveGuide(guide);
    }).catch(() => {}));
  }
  event.respondWith(network.catch(() => offline(guide)));
});
