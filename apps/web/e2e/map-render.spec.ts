import { test, expect } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

/**
 * Does the map actually paint and load data on FIRST render?
 *
 * The endpoint is covered by api-map.spec.ts. This asserts the other half —
 * that the MapLibre instance reaches a loaded style and fetches its first
 * viewport without the user having to interact.
 *
 * That is not a given: MapLibre starts a web worker from a
 * `new URL(..., import.meta.url)` that Turbopack does not emit as an asset, so
 * the request returns the HTML 404 page, the browser rejects it on MIME type,
 * and the style then silently never finishes — no error event, no console
 * trace, just a blank canvas. scripts/copy-maplibre-worker.mjs plus
 * setWorkerUrl() is the fix; this test is what proves it stays fixed.
 */

test.describe("household map renders", () => {
  test.beforeEach(async ({ page }) => {
    await page
      .context()
      .addCookies([{ name: "identipet_dev_role", value: "administrator", url: APP_ORIGIN }]);
  });

  test("serves the MapLibre worker as JavaScript, not an HTML 404", async ({ page }) => {
    const response = await page.request.get("/maplibre/maplibre-gl-worker.mjs");
    expect(response.status()).toBe(200);
    // The exact failure mode: an HTML body here means the worker never starts.
    expect(response.headers()["content-type"] ?? "").not.toContain("text/html");

    const shared = await page.request.get("/maplibre/maplibre-gl-shared.mjs");
    expect(shared.status()).toBe(200);
  });

  test("requests the worker and loads households without interaction", async ({ page }) => {
    const workerRequests: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes("maplibre-gl-worker")) workerRequests.push(r.url());
    });

    const dataRequests: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes("/api/map/households")) dataRequests.push(r.url());
    });

    await page.goto("/map");

    // The status line is the component's own readiness signal.
    await expect(page.getByText(/household(s)? in view/)).toBeVisible({ timeout: 30_000 });

    expect(workerRequests.length).toBeGreaterThan(0);
    expect(dataRequests.length).toBeGreaterThan(0);
    // Bounds are always sent — the endpoint refuses a request without them.
    expect(dataRequests[0]).toContain("west=");
  });
});
