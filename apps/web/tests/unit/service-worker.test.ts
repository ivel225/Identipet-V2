import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, beforeEach } from "vitest";

const SW = readFileSync(join(import.meta.dirname, "../../public/sw.js"), "utf8");

interface Harness {
  handle: (request: Request) => Promise<Response>;
  activate: () => Promise<unknown>;
  install: () => Promise<unknown>;
  cacheNames: () => string[];
  cacheControl: string;
  /** Requests the worker sent to the network. */
  fetched: string[];
  /** Writes the worker actually committed, per cache. */
  written: { cache: string; url: string }[];
  /** Writes handed to waitUntil rather than left dangling. */
  awaited: number;
  seed: (url: string, body: string, cache?: string) => void;
  offline: boolean;
  /** Make the next network answer look like a followed redirect. */
  redirect: boolean;
}

function load(): Harness {
  const storage = new Map<string, Map<string, Response>>();
  function cache(name: string) {
    if (!storage.has(name)) storage.set(name, new Map());
    return storage.get(name)!;
  }
  function key(request: Request | string) {
    return typeof request === "string" ? request : request.url;
  }
  const h: Harness = {
    handle: async () => new Response(),
    activate: async () => {},
    install: async () => {},
    cacheNames: () => [...storage.keys()],
    cacheControl: "",
    fetched: [],
    written: [],
    awaited: 0,
    seed: (url, body, name = "identipet-assets-v2") => cache(name).set(url, new Response(body)),
    offline: false,
    redirect: false,
  };

  const cacheFor = (name: string) => ({
    async put(request: Request, response: Response) {
      h.written.push({ cache: name, url: request.url });
      cache(name).set(request.url, response);
    },
    async match(request: Request | string) {
      return cache(name).get(key(request))?.clone();
    },
    async delete(request: Request | string) {
      return cache(name).delete(key(request));
    },
  });

  const scope = {
    self: {
      location: { origin: "https://example.test" },
      addEventListener(kind: string, fn: (event: unknown) => void) {
        if (kind === "activate" || kind === "install") {
          h[kind] = () =>
            new Promise((resolve) => {
              fn({ waitUntil: (value: Promise<unknown>) => resolve(value) });
            });
        }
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
      async keys() {
        return h.cacheNames();
      },
      async delete(name: string) {
        return storage.delete(name);
      },
    },
    fetch: async (request: Request) => {
      h.fetched.push(request.url);
      if (h.offline) throw new TypeError("Failed to fetch");

      const answer = new Response("from network", { headers: { "Cache-Control": h.cacheControl } });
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

describe("private document and asset cache boundaries", () => {
  it("installs if the public shell cannot be fetched", async () => {
    sw.offline = true;
    await expect(sw.install()).resolves.toBeUndefined();
  });

  it("never saves household HTML and never serves an older private navigation", async () => {
    const url = "https://example.test/owners/test";
    sw.seed(url, "private household data", "identipet-shell-v1");
    sw.seed("https://example.test/offline.html", "public fallback", "identipet-shell-v2");
    const request = new Request(url);
    Object.defineProperty(request, "mode", { value: "navigate" });

    expect(await (await sw.handle(request)).text()).toBe("from network");
    expect(sw.written).toEqual([]);
    sw.offline = true;
    expect(await (await sw.handle(request)).text()).toBe("public fallback");

    await sw.activate();
    expect(sw.cacheNames()).toEqual(["identipet-shell-v2"]);
  });

  it.each(["private", "public, no-store", "max-age=0, no-cache"])(
    "evicts a previously cached public asset when it becomes %s",
    async (cacheControl) => {
      const request = asset("/icon.svg");
      sw.seed(request.url, "old copy");
      sw.cacheControl = cacheControl;
      expect(await (await sw.handle(request)).text()).toBe("from network");
      expect(sw.written).toEqual([]);

      sw.offline = true;
      await expect(sw.handle(request)).rejects.toThrow("Failed to fetch");
    },
  );
});
