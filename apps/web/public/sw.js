/**
 * IdentiPet service worker.
 *
 * The caching policy is DENY-FIRST. Everything is excluded unless it matches an
 * explicit allow rule, because the failure mode here is not a stale asset — it
 * is a household's address sitting in a phone's cache after that phone has been
 * handed to someone else.
 *
 * NEVER CACHED, structurally:
 *
 *   * Anything under /api/ — these are per-viewer and permission-dependent. A
 *     scan result for a veterinary staff member contains an owner's phone
 *     number; the same URL for field personnel does not. Caching by URL would
 *     serve one role's response to another.
 *   * Anything cross-origin — which is how map tiles are excluded. A cached
 *     basemap is a large, slowly-staling copy of someone else's data, and it is
 *     not what makes this app useful offline.
 *   * Any request that is not a GET.
 *   * Any request carrying an Authorization header.
 *   * Any response that is not the page that was asked for — an error page, or
 *     a followed redirect. See `worthKeeping`; both were being stored under
 *     the requesting URL, and a redirect to /sign-in is the ordinary outcome
 *     of an expired session.
 *
 * WHAT IS CACHED: the app shell (visited routes) and same-origin static assets.
 *
 * Known limitation, stated plainly: this is runtime caching, not a precache
 * manifest. A route works offline only after it has been visited online at
 * least once. That is acceptable for this pilot — field staff sign in and load
 * the app before going out — but it is a real constraint, not an oversight.
 */

const VERSION = "v1";
const SHELL_CACHE = `identipet-shell-${VERSION}`;
const ASSET_CACHE = `identipet-assets-${VERSION}`;
const OFFLINE_URL = "/offline";

/** Caches this worker owns. Anything else found at activate time is deleted. */
const OWNED_CACHES = [SHELL_CACHE, ASSET_CACHE];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      /*
        The offline fallback is the one thing worth fetching up front: it is
        what a user sees when they open the app with no connection at all.

        Failing to get it must not fail the INSTALL. `cache.add` rejects on any
        network hiccup, an unhandled rejection here aborts installation, and
        the result is no service worker at all — no offline support, no purge
        handler, nothing — decided by one bad moment on a municipal connection
        and announced nowhere. The fetch handler already falls back to a plain
        503 when the offline page is missing, so installing without it is
        strictly better than not installing.
      */
      try {
        const cache = await caches.open(SHELL_CACHE);
        await cache.add(new Request(OFFLINE_URL, { cache: "reload" }));
      } catch {
        /* Degraded, not broken. The worker still caches and still purges. */
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names.filter((name) => !OWNED_CACHES.includes(name)).map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

/**
 * The allow-list. Read this as the complete answer to "what may be stored".
 */
/**
 * Assets whose URL changes when their contents change.
 *
 * Only `/_next/static/`. Every name under it carries a content hash, so a
 * changed asset is a different URL and a cached copy is simply never requested
 * again. That is the entire justification for serving these cache-first, and it
 * is worth stating narrowly, because it used to be stated for six patterns and
 * held for one.
 */
function isImmutableAsset(url) {
  return url.pathname.startsWith("/_next/static/");
}

/**
 * Same-origin assets with STABLE names, which must not be served cache-first.
 *
 * These were in the same list as the hashed bundles, under a comment explaining
 * that cache-first was safe because the names carry content hashes. Four of
 * them are fixed strings and `/maplibre/` ships `maplibre-gl-worker.mjs` and
 * `maplibre-gl-shared.mjs` — no hash anywhere. So cache-first pinned the first
 * copy a browser ever saw, and the only thing that could dislodge it was
 * someone remembering to hand-edit `VERSION`, which is a literal `"v1"` that no
 * build step touches.
 *
 * For the icons and the manifest that is stale decoration. For the MapLibre
 * worker it is a correctness fault: upgrade the dependency and a returning
 * browser runs the OLD worker against the NEW main bundle, which fails inside
 * the worker rather than visibly — and only for browsers that already had it,
 * so it does not reproduce for whoever checks the deployment.
 *
 * Network-first, cache as the fallback. Offline still works, because the
 * fallback is the copy that was already there; what changes is that being
 * online now heals it.
 */
function isRevalidatingAsset(url) {
  return (
    url.pathname.startsWith("/maplibre/") ||
    url.pathname === "/manifest.webmanifest" ||
    url.pathname === "/icon.svg" ||
    url.pathname === "/icon-maskable.svg" ||
    url.pathname === "/favicon.ico"
  );
}

/** The deny-list, applied before anything else. */
function mustNeverCache(request, url) {
  if (request.method !== "GET") return true;
  // Cross-origin covers map tiles, fonts from third parties, everything else.
  if (url.origin !== self.location.origin) return true;
  // Per-viewer, permission-dependent responses.
  if (url.pathname.startsWith("/api/")) return true;
  if (request.headers.has("Authorization")) return true;
  return false;
}

/**
 * Whether a navigation's response is the page it was asked for.
 *
 * The cache is keyed by the REQUEST url, and `fetch` is perfectly happy to
 * return something else under it. Two ways that happened here:
 *
 *   * A REDIRECT. `(app)/layout.tsx` sends anyone without a viewer to
 *     /sign-in — an expired session, a revoked device — so the first
 *     navigation on a phone left overnight follows that redirect and comes
 *     back 200 carrying the sign-in page. Stored, that body becomes the cached
 *     copy of /owners. The worker had no check for this on the assumption that
 *     `Cache.put` refuses a redirected response; it does not. It refuses an
 *     `opaqueredirect`, which is a different thing, and a followed redirect
 *     goes straight in. So the good offline copy of a page is replaced by a
 *     login form, and the person who signs back in and walks out of signal is
 *     shown it with nothing to explain why.
 *
 *   * An ERROR PAGE. A 404 or a 500 is `ok: false` and was cached like any
 *     other body, so a transient blip during one navigation became that URL's
 *     offline copy until the next successful online visit. Offline, a record's
 *     address would then answer "Record not found" — telling somebody at a
 *     gate that a household is not registered, when the truth is that we
 *     cannot say. A confident wrong answer, in place of the offline page.
 *
 * The asset branch has always checked `response.ok`. This is that check, plus
 * the one the redirect needs.
 */
function worthKeeping(response) {
  return response.ok && !response.redirected;
}

/**
 * Write a response to a cache, if it is worth keeping.
 *
 * `event.waitUntil`, so the write survives the worker being shut down between
 * returning the response and finishing the copy — without it a thing can appear
 * to have been cached and simply not be there. The navigation path said exactly
 * that and did it; the asset path did neither, and called `cache.put` bare: no
 * `waitUntil`, no `worthKeeping`, and no `catch`, so a redirected asset was
 * cacheable and a quota failure was an unhandled rejection.
 *
 * One writer, so the three things that must be true of every cache write cannot
 * drift apart again.
 */
function keep(event, cacheName, request, response) {
  if (!worthKeeping(response)) return;

  const copy = response.clone();
  event.waitUntil(
    caches
      .open(cacheName)
      .then((cache) => cache.put(request, copy))
      .catch(() => {
        /* Something that failed to cache is something that loads online. */
      }),
  );
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (mustNeverCache(request, url)) {
    // Straight to the network, and deliberately no fallback: a failed API call
    // must surface as a failure so the app can show its offline state, not
    // silently resolve with something stale.
    return;
  }

  // Navigations: network first, then a previously visited copy, then the
  // offline page. Network-first matters because a staff tool showing
  // yesterday's vaccination status is worse than showing nothing.
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          keep(event, SHELL_CACHE, request, response);
          return response;
        } catch {
          const cached = await caches.match(request);
          if (cached) return cached;
          const offline = await caches.match(OFFLINE_URL);
          if (offline) return offline;
          return new Response("Offline", { status: 503, statusText: "Offline" });
        }
      })(),
    );
    return;
  }

  if (isImmutableAsset(url)) {
    /*
      Cache-first, which is safe here and ONLY here.

      It rests on every name under `/_next/static/` carrying a content hash, so
      a changed asset is a different URL and the cached copy is simply never
      requested again. That holds for a production build, which is the only
      build this worker is ever registered by.

      It does NOT hold for a development build — Turbopack's chunk names are
      stable, so cache-first would pin the first version the browser ever saw.
      That is why `ServiceWorkerRegistrar` unregisters this worker and deletes
      its caches outside production, rather than just declining to install it:
      a worker left behind by a production build served on the same origin
      keeps answering after that origin goes back to `next dev`.
    */
    event.respondWith(
      (async () => {
        const cached = await caches.match(request);
        if (cached) return cached;

        const response = await fetch(request);
        keep(event, ASSET_CACHE, request, response);
        return response;
      })(),
    );
    return;
  }

  if (isRevalidatingAsset(url)) {
    /*
      Network-first for everything whose name does not change with its
      contents. See `isRevalidatingAsset` — the MapLibre worker is the one
      where being a version behind is a fault rather than a blemish.

      The cache is the OFFLINE path, not the fast path. A field phone with no
      signal still gets the copy it had; a phone with signal gets the current
      one and updates what it kept.
    */
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          keep(event, ASSET_CACHE, request, response);
          return response;
        } catch {
          const cached = await caches.match(request);
          if (cached) return cached;
          throw new Error(`Offline and never cached: ${url.pathname}`);
        }
      })(),
    );
  }
});

/**
 * Purge on demand.
 *
 * The app posts this on sign-out and on device revocation. Without it, a
 * revoked device keeps whatever shell pages it had already visited — which is
 * exactly the situation revocation exists to prevent.
 */
self.addEventListener("message", (event) => {
  if (event.data?.type !== "identipet:purge") return;

  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.map((name) => caches.delete(name)));
      // Re-seed the offline page so the app still degrades gracefully after a
      // purge rather than showing the browser's own error page.
      const cache = await caches.open(SHELL_CACHE);
      await cache.add(new Request(OFFLINE_URL, { cache: "reload" })).catch(() => {});

      const clients = await self.clients.matchAll();
      for (const client of clients) client.postMessage({ type: "identipet:purged" });
    })(),
  );
});
