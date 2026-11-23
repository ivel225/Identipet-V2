/** Cache only the public offline shell and approved same-origin assets. */
const VERSION = "v2";
const SHELL_CACHE = `identipet-shell-${VERSION}`;
const ASSET_CACHE = `identipet-assets-${VERSION}`;
const OFFLINE_URL = "/offline.html";
const OWNED_CACHES = [SHELL_CACHE, ASSET_CACHE];

function isOldIdentiPetCache(name) {
  return /^identipet-(shell|assets)-/.test(name) && !OWNED_CACHES.includes(name);
}

function worthKeeping(response) {
  const cacheControl = response.headers.get("cache-control") ?? "";
  return (
    response.ok &&
    !response.redirected &&
    !/(?:^|,)\s*(?:private|no-store|no-cache)(?:\s*=|\s*,|\s*$)/i.test(cacheControl) &&
    response.headers.get("vary")?.trim() !== "*"
  );
}

async function seedOfflineShell() {
  const request = new Request(new URL(OFFLINE_URL, self.location.origin), {
    cache: "reload",
    credentials: "omit",
  });
  const response = await fetch(request);
  if (worthKeeping(response)) await (await caches.open(SHELL_CACHE)).put(request, response);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    seedOfflineShell()
      .catch(() => {})
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter(isOldIdentiPetCache).map((name) => caches.delete(name)));
      await self.clients.claim();
    })(),
  );
});

function isImmutableAsset(url) {
  return url.pathname.startsWith("/_next/static/");
}

function isRevalidatingAsset(url) {
  return (
    url.pathname.startsWith("/maplibre/") ||
    url.pathname === "/manifest.webmanifest" ||
    url.pathname === "/icon.svg" ||
    url.pathname === "/icon-maskable.svg" ||
    url.pathname === "/favicon.ico"
  );
}

function keep(event, cache, request, response) {
  if (!worthKeeping(response)) {
    event.waitUntil(cache.delete(request).catch(() => {}));
    return;
  }
  event.waitUntil(cache.put(request, response.clone()).catch(() => {}));
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith("/api/") ||
    request.headers.has("Authorization")
  )
    return;

  if (request.mode === "navigate") {
    // Serving an old authenticated document could expose household records
    // after sign-out or a change of officer. Navigation always uses the network.
    event.respondWith(
      fetch(request, { cache: "no-store" }).catch(async () => {
        const cache = await caches.open(SHELL_CACHE);
        const offline = await cache.match(new URL(OFFLINE_URL, self.location.origin).href);
        return (
          offline ??
          new Response("<h1>You are offline</h1><p>Reconnect and reload this page.</p>", {
            status: 503,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          })
        );
      }),
    );
    return;
  }

  const immutable = isImmutableAsset(url);
  if (!immutable && !isRevalidatingAsset(url)) return;
  // The asset server receives neither cookies nor authorization.
  const publicRequest = new Request(request, { credentials: "omit" });
  event.respondWith(
    (async () => {
      const cache = await caches.open(ASSET_CACHE);
      if (immutable) {
        const cached = await cache.match(publicRequest);
        if (cached) return cached;
      }
      try {
        const response = await fetch(publicRequest);
        keep(event, cache, publicRequest, response);
        return response;
      } catch (error) {
        const cached = await cache.match(publicRequest);
        if (cached) return cached;
        throw error;
      }
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type !== "identipet:purge") return;
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.map((name) => caches.delete(name)));
      await seedOfflineShell().catch(() => {});
      const clients = await self.clients.matchAll();
      for (const client of clients) client.postMessage({ type: "identipet:purged" });
    })(),
  );
});
