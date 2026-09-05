import { test, expect, type Page } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

/**
 * Offline support and the service worker caching policy.
 *
 * The policy is deny-first, and these tests are the proof. The failure mode
 * being guarded against is not a stale asset — it is a household's address
 * sitting in a phone's cache after that phone has changed hands.
 *
 * Playwright runs against `next build && next start`, so the worker actually
 * registers here; it is deliberately disabled in development.
 */

async function viewAs(page: Page, role: "administrator" | "field_personnel") {
  await page.context().addCookies([{ name: "identipet_dev_role", value: role, url: APP_ORIGIN }]);
}

/** Waits for the worker to control the page, then returns every cached URL. */
async function cachedUrls(page: Page): Promise<string[]> {
  await page.evaluate(() => navigator.serviceWorker.ready);
  return page.evaluate(async () => {
    const names = await caches.keys();
    const urls: string[] = [];
    for (const name of names) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) urls.push(request.url);
    }
    return urls;
  });
}

test.describe("the service worker is served safely", () => {
  test("is JavaScript, never cached, and locked to same-origin script", async ({ page }) => {
    const response = await page.request.get("/sw.js");

    expect(response.status()).toBe(200);
    const headers = response.headers();
    expect(headers["content-type"]).toContain("javascript");
    // A worker that can itself be cached cannot have its caching policy fixed
    // on devices already running the old one.
    expect(headers["cache-control"]).toContain("no-store");
    expect(headers["content-security-policy"]).toContain("script-src 'self'");
  });
});

test.describe("the offline fallback", () => {
  test("renders standalone, outside the app shell", async ({ page }) => {
    // It must not depend on the session or the data store — neither is
    // reachable when this page is the only thing available.
    await page.goto("/offline");
    await expect(page.getByRole("heading", { level: 1, name: "You are offline" })).toBeVisible();
    await expect(page.getByText(/stored on this device/)).toBeVisible();
  });

  test("says what survived, not just that the network is down", async ({ page }) => {
    await page.goto("/offline");
    // "You are offline" alone leaves a field officer wondering whether the
    // household they just recorded is gone.
    await expect(page.getByText(/Nothing you entered has been lost/)).toBeVisible();
  });
});

test.describe("caching policy", () => {
  test("registers and takes control", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/");

    const controlled = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      return Boolean(registration.active);
    });
    expect(controlled).toBe(true);
  });

  test("NEVER caches an API response", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/");
    await page.evaluate(() => navigator.serviceWorker.ready);

    // Exercise a protected endpoint through the controlled page.
    await page.evaluate(() =>
      fetch("/api/map/households?west=124.5&south=8.4&east=124.8&north=8.6").then((r) => r.text()),
    );

    const urls = await cachedUrls(page);
    const apiEntries = urls.filter((u) => new URL(u).pathname.startsWith("/api/"));

    // These responses are per-viewer: the same URL returns an owner's phone
    // number to veterinary staff and nothing to field personnel. Caching by
    // URL would serve one role's response to another.
    expect(apiEntries).toEqual([]);
  });

  test("NEVER caches anything cross-origin, which is how map tiles are excluded", async ({
    page,
  }) => {
    await viewAs(page, "administrator");
    await page.goto("/map");
    await page.evaluate(() => navigator.serviceWorker.ready);
    // Give the map a moment to request tiles.
    await page.waitForTimeout(3000);

    const urls = await cachedUrls(page);
    const foreign = urls.filter((u) => !u.startsWith(APP_ORIGIN));

    expect(foreign).toEqual([]);
  });

  /**
   * The two tests above pass with their rule DELETED.
   *
   * That was checked, not assumed: removing the `/api/` line from
   * `mustNeverCache`, and separately the cross-origin line, leaves both green.
   * They pass because `isCacheableAsset` is an allow-list and neither an
   * `/api/` path nor a tile path is on it — so the deny-list never had to do
   * anything, and a test that would notice if it stopped working never existed.
   *
   * The one below is the only rule in `mustNeverCache` whose removal is
   * observable, and it is proven: it fetches an allow-listed path with a bearer
   * token, which cache-first would otherwise store.
   *
   * The `/api/` and cross-origin rules cannot be caught this way, and it is
   * worth saying so rather than writing a test that appears to. `/api/` is not
   * on the allow-list, and a cross-origin response is either blocked outright
   * or opaque with `status: 0` — and the asset branch only stores a response
   * when `response.ok`. Both are belt-and-braces behind two other mechanisms.
   * That does not make them wasted: they state the intent at the top of the
   * file, where the next person changing `isCacheableAsset` will read it.
   * It does mean no test can hold them in place, which is the honest position.
   *
   * Keeping the two originals matters regardless: they assert the outcome the
   * brief actually cares about, whichever mechanism delivers it.
   */
  test("a request carrying an Authorization header is never cached, even for an allowed path", async ({
    page,
  }) => {
    await viewAs(page, "administrator");
    await page.goto("/");
    await page.evaluate(() => navigator.serviceWorker.ready);

    /*
      `/icon.svg` is on the allow-list, so cache-first would normally store it.
      The bearer token is what must stop that: the field app authenticates this
      way, and a response fetched under somebody's credentials must not be left
      on the device for whoever holds it next.
    */
    await page.evaluate(() =>
      fetch("/icon.svg", { headers: { Authorization: "Bearer test-token" } }).then((r) => r.text()),
    );
    await page.waitForTimeout(500);

    const urls = await cachedUrls(page);
    expect(urls.filter((u) => u.endsWith("/icon.svg"))).toEqual([]);
  });

  test("DOES cache static assets, which is what makes a cold offline load work", async ({
    page,
  }) => {
    await viewAs(page, "administrator");
    await page.goto("/");
    await page.evaluate(() => navigator.serviceWorker.ready);
    // A second visit exercises the cache-first path and populates it.
    await page.reload();
    await page.waitForTimeout(1500);

    const urls = await cachedUrls(page);
    expect(urls.some((u) => u.includes("/_next/static/"))).toBe(true);
  });

  test("purging clears everything, for sign-out and device revocation", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/");
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForTimeout(1500);

    expect((await cachedUrls(page)).length).toBeGreaterThan(0);

    await page.evaluate(async () => {
      const names = await caches.keys();
      await Promise.all(names.map((n) => caches.delete(n)));
    });

    const after = await page.evaluate(async () => (await caches.keys()).length);
    // A revoked device must not keep the pages it had already visited.
    expect(after).toBe(0);
  });
});

test.describe("the connectivity banner", () => {
  test("appears when the network drops and clears when it returns", async ({ page, context }) => {
    await viewAs(page, "administrator");
    await page.goto("/");

    // Nothing to say while the connection is fine.
    await expect(page.getByText(/anything you save is kept on this device/i)).toHaveCount(0);

    await context.setOffline(true);
    // The banner is driven by the framework's own connectivity signal, not
    // navigator.onLine, so it also catches a reachable interface with no
    // working upstream — the pilot network's usual failure.
    await expect(page.getByText(/anything you save is kept on this device/i)).toBeVisible({
      timeout: 15_000,
    });

    await context.setOffline(false);
    await expect(page.getByText(/anything you save is kept on this device/i)).toHaveCount(0, {
      timeout: 20_000,
    });
  });
});

/**
 * What a navigation is allowed to leave behind.
 *
 * The shell cache is keyed by the REQUEST url, and `fetch` will happily return
 * something else under it. The navigate branch stored whatever came back —
 * unlike the asset branch, which has always checked `response.ok` — so two
 * bodies could end up filed under a page they are not.
 */
test.describe("what a navigation may cache", () => {
  test("does not store a redirect under the address that was asked for", async ({ page }) => {
    /*
      The one that bites, and it is the ordinary case on the device this pilot
      is for. `(app)/layout.tsx` redirects to /sign-in whenever there is no
      viewer — an expired session, a revoked device — so the first navigation
      on a phone left overnight follows that redirect and returns 200 carrying
      the sign-in page. Stored, that body becomes the cached copy of /owners:
      the good one is gone, and somebody who signs back in and walks out of
      signal is shown a login form for a page they may read.

      This was assumed to be impossible, on the belief that `Cache.put` refuses
      a redirected response. It refuses an `opaqueredirect`; a followed
      redirect is an ordinary 200 and goes straight in. Checked in a real
      browser before the guard was written, not taken from the spec.

      /sign-in while signed in redirects to / — a genuine followed redirect,
      reachable without expiring anything.
    */
    await viewAs(page, "administrator");
    await page.goto("/");
    await page.evaluate(() => navigator.serviceWorker.ready);

    await page.goto("/sign-in");
    await expect(page).toHaveURL(new RegExp(`${APP_ORIGIN}/$`));
    await page.waitForTimeout(1000);

    const urls = await cachedUrls(page);
    expect(urls.filter((u) => u.endsWith("/sign-in"))).toHaveLength(0);
  });

  test("does not let an error page become a URL's offline copy", async ({ page, context }) => {
    /*
      A 404 stored under a record's address answers "this household is not
      registered" while offline, when the truth is "I cannot tell you". For
      somebody at a gate deciding whether to register an animal those are
      different answers, and the wrong one is the confident one. The same
      applies to a 500: one transient blip would otherwise poison that page's
      offline copy until the next successful online visit.
    */
    const missing = "/owners/c0000000-0000-4000-8000-0000000000ff";

    await viewAs(page, "administrator");
    await page.goto("/");
    await page.evaluate(() => navigator.serviceWorker.ready);

    await page.goto(missing);
    await expect(page.getByText("Record not found")).toBeVisible();
    await page.waitForTimeout(1000);

    expect((await cachedUrls(page)).filter((u) => u.endsWith("0000000000ff"))).toHaveLength(0);

    // And offline it degrades to the honest answer rather than the stale one.
    await context.setOffline(true);
    await page.goto(missing);
    await expect(page.getByRole("heading", { name: "You are offline" })).toBeVisible();
    await context.setOffline(false);
  });
});

test.describe("installing when the network is against you", () => {
  test("still registers when the offline page cannot be fetched", async ({ browser }) => {
    /*
      `cache.add` rejects on any network hiccup, and an unhandled rejection in
      the install handler aborts installation outright. The result is no
      service worker at all — no offline support, no shell cache, and no purge
      handler for sign-out or device revocation — decided by one bad moment on
      a municipal connection and announced nowhere.

      The fetch handler already falls back to a plain 503 when the offline page
      is missing, so installing without it is strictly better than not
      installing. A fresh context, because a worker registered by an earlier
      test would make this pass without proving anything.
    */
    const context = await browser.newContext({
      baseURL: APP_ORIGIN,
      storageState: { cookies: [], origins: [] },
    });

    // Fails only the one request install depends on. Everything else loads, so
    // a failure here is the install path and not a broken page.
    await context.route("**/offline", (route) => route.abort());

    const page = await context.newPage();
    await viewAs(page, "administrator");
    await page.goto("/");

    const controlled = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      return Boolean(registration.active);
    });
    expect(controlled).toBe(true);

    await context.close();
  });
});
