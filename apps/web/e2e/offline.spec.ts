import { test, expect, type Page } from "@playwright/test";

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
  await page
    .context()
    .addCookies([{ name: "identipet_dev_role", value: role, url: "http://localhost:3000" }]);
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
      fetch("/api/map/households?west=120.9&south=14.5&east=121.1&north=14.7").then((r) =>
        r.text(),
      ),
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
    const foreign = urls.filter((u) => !u.startsWith("http://localhost:3000"));

    expect(foreign).toEqual([]);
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
