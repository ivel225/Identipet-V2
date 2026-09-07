import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, beforeEach } from "vitest";

/**
 * The service worker, driven rather than read.
 *
 * It had no tests of any kind. Three real defects had already been found in it
 * by inspection — redirects cached, error pages cached, `install` aborting on a
 * failed `/offline` fetch — and inspection is what found the two below as well,
 * which is the argument for this file: the worker decides what a phone with no
 * signal shows a field officer, and nothing was exercising a single line of it.
 *
 * ## What was wrong
 *
 * Cache-first was applied to six URL patterns under a comment explaining that
 * it was safe because "every name under `/_next/static/` carries a content
 * hash". That is true of one of the six. `/maplibre/` ships
 * `maplibre-gl-worker.mjs` and `maplibre-gl-shared.mjs`, and the manifest and
 * three icons are fixed strings — so cache-first pinned the first copy a
 * browser ever saw, and the only thing that could dislodge it was somebody
 * remembering to hand-edit `VERSION`, a literal `"v1"` no build step touches.
 *
 * For the icons that is stale decoration. For the MapLibre worker it is a
 * correctness fault: upgrade the dependency and a returning browser runs the
 * OLD worker against the NEW main bundle. It fails inside a worker rather than
 * visibly, and only for browsers that already had it — so it does not
 * reproduce for whoever checks the deployment.
 *
 * The asset path also called `cache.put` bare, where the navigation path
 * wrapped the same write in `event.waitUntil` and explained why: without it the
 * write does not survive the worker being shut down between returning the
 * response and finishing the copy, so a thing can appear to have been cached
 * and simply not be there. Assets are what make a cached page work offline at
 * all, so losing those writes is losing the offline mode while appearing to
 * have one.
 *
 * ## How it is driven
 *
 * `sw.js` registers its listeners against `self` at module scope, so it cannot
 * be imported. It is evaluated here with a stubbed `self`, `caches` and
 * `fetch`, and the captured `fetch` handler is called with real `Request`
 * objects. That runs the shipped file — not a copy of its logic — which is the
 * only version of this test worth having.
 */

const SW = readFileSync(join(import.meta.dirname, "../../public/sw.js"), "utf8");

interface Harness {
  handle: (request: Request) => Promise<Response>;
  /** Requests the worker sent to the network. */
  fetched: string[];
  /** Writes the worker actually committed, per cache. */
  written: { cache: string; url: string }[];
  /** Writes handed to waitUntil rather than left dangling. */
  awaited: number;
  seed: (url: string, body: string) => void;
  offline: boolean;
  /** Make the next network answer look like a followed redirect. */
  redirect: boolean;
}

function load(): Harness {
  const stored = new Map<string, Response>();
  const h: Harness = {
    handle: async () => new Response(),
    fetched: [],
    written: [],
    awaited: 0,
    seed: (url, body) => stored.set(url, new Response(body)),
    offline: false,
    redirect: false,
  };

  const cacheFor = (name: string) => ({
    async put(request: Request, response: Response) {
      h.written.push({ cache: name, url: request.url });
      stored.set(request.url, response);
    },
    async match(request: Request) {
      return stored.get(request.url)?.clone();
    },
  });

  const scope = {
    self: {
      location: { origin: "https://example.test" },
      addEventListener(kind: string, fn: (event: unknown) => void) {
        if (kind !== "fetch") return;
        h.handle = async (request: Request) => {
          let answer: Promise<Response> | null = null;
          const pending: Promise<unknown>[] = [];
          fn({
            request,
            respondWith(value: Promise<Response>) {
              answer = value;
            },
            waitUntil(value: Promise<unknown>) {
              h.awaited += 1;
              pending.push(value);
            },
          });
          const response = answer ? await answer : new Response(null, { status: 599 });
          // Settling these is what a browser does before killing the worker.
          await Promise.all(pending);
          return response;
        };
      },
      skipWaiting: async () => {},
      clients: { claim: async () => {} },
    },
    caches: {
      async open(name: string) {
        return cacheFor(name);
      },
      async match(request: Request) {
        return stored.get(request.url)?.clone();
      },
      async keys() {
        return [];
      },
      async delete() {
        return true;
      },
    },
    fetch: async (request: Request) => {
      h.fetched.push(request.url);
      if (h.offline) throw new TypeError("Failed to fetch");

      const answer = new Response("from network");
      if (h.redirect) {
        // `redirected` is read-only on a real Response, and it is the only
        // thing distinguishing a followed redirect from an ordinary 200.
        Object.defineProperty(answer, "redirected", { value: true });
      }
      return answer;
    },
  };

  new Function("self", "caches", "fetch", "Response", "Request", "URL", SW)(
    scope.self,
    scope.caches,
    scope.fetch,
    Response,
    Request,
    URL,
  );

  return h;
}

let sw: Harness;
beforeEach(() => {
  sw = load();
});

const asset = (path: string) => new Request(`https://example.test${path}`);

describe("an asset whose name never changes", () => {
  /*
    `/maplibre/maplibre-gl-worker.mjs` is the case that matters. Being one
    version behind the main bundle fails inside a worker, invisibly, and only
    for browsers that already hold the old copy.
  */
  it("is fetched from the network even when a copy is cached", async () => {
    sw.seed("https://example.test/maplibre/maplibre-gl-worker.mjs", "old worker");

    const response = await sw.handle(asset("/maplibre/maplibre-gl-worker.mjs"));

    expect(sw.fetched).toContain("https://example.test/maplibre/maplibre-gl-worker.mjs");
    expect(await response.text()).toBe("from network");
  });

  it("falls back to the cached copy when there is no signal", async () => {
    // The cache is the OFFLINE path, not the fast path. A field phone with no
    // signal still gets the map it had.
    sw.seed("https://example.test/maplibre/maplibre-gl-worker.mjs", "old worker");
    sw.offline = true;

    expect(await (await sw.handle(asset("/maplibre/maplibre-gl-worker.mjs"))).text()).toBe(
      "old worker",
    );
  });

  it.each(["/manifest.webmanifest", "/icon.svg", "/icon-maskable.svg", "/favicon.ico"])(
    "%s is revalidated too, not pinned",
    async (path) => {
      // Stale decoration rather than a fault, but they were pinned by the same
      // comment and the same line, so they are freed by the same fix.
      sw.seed(`https://example.test${path}`, "old");

      expect(await (await sw.handle(asset(path))).text()).toBe("from network");
    },
  );
});

describe("an asset whose name carries a content hash", () => {
  it("is served from cache without touching the network", async () => {
    /*
      The other end, and the reason cache-first exists at all. A changed bundle
      is a different URL, so the cached copy is never requested again — and
      re-fetching these on every load would throw away the offline shell for no
      benefit.
    */
    sw.seed("https://example.test/_next/static/chunks/abc123.js", "hashed bundle");

    const response = await sw.handle(asset("/_next/static/chunks/abc123.js"));

    expect(await response.text()).toBe("hashed bundle");
    expect(sw.fetched).toEqual([]);
  });

  it("is cached on the way through when it was not held yet", async () => {
    await sw.handle(asset("/_next/static/chunks/new.js"));

    expect(sw.written.map((w) => w.url)).toContain(
      "https://example.test/_next/static/chunks/new.js",
    );
  });
});

describe("every cache write", () => {
  it("is handed to waitUntil, not left to race the worker being killed", async () => {
    /*
      The navigation path said exactly this and did it; the asset path did
      neither. Without `waitUntil` the write does not survive the worker being
      shut down between returning the response and finishing the copy, so an
      asset can appear to have been cached and simply not be there — which is
      the offline mode failing while appearing to work.
    */
    await sw.handle(asset("/_next/static/chunks/new.js"));

    expect(sw.awaited).toBeGreaterThan(0);
  });

  it("refuses a redirected response", async () => {
    /*
      A redirect to the sign-in page, cached under the URL of a bundle, is then
      served to every later request for that bundle — and this branch is
      cache-first, so nothing ever asks the network again.

      The navigation path filtered these through `worthKeeping`. The asset path
      checked only `response.ok`, and a followed redirect IS ok: that is the
      whole trap. This drives the worker with one rather than asserting what a
      Response is.
    */
    sw.redirect = true;

    await sw.handle(asset("/_next/static/chunks/new.js"));

    expect(sw.written).toEqual([]);
  });

  it("still caches an ordinary answer, so the filter is not refusing everything", async () => {
    // The counterfactual for the assertion above: a `keep` that wrote nothing
    // would satisfy it and destroy the offline shell.
    sw.redirect = false;

    await sw.handle(asset("/_next/static/chunks/new.js"));

    expect(sw.written).toHaveLength(1);
  });
});

describe("what is never cached at all", () => {
  it.each(["/api/pets/search", "/api/scan/resolve"])("%s is left to the network", async (path) => {
    // Per-viewer, permission-dependent, and the one thing a stale copy could
    // do is show one member of staff another's answer.
    const response = await sw.handle(asset(path));

    expect(response.status).toBe(599);
    expect(sw.written).toEqual([]);
  });

  it("a cross-origin request is left alone", async () => {
    // Map tiles above all. The brief forbids caching them for offline use.
    const response = await sw.handle(new Request("https://tiles.example.org/1/2/3.png"));

    expect(response.status).toBe(599);
    expect(sw.written).toEqual([]);
  });
});
