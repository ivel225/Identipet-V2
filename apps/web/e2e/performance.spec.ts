import { test, expect, type APIRequestContext } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

/**
 * Performance budgets.
 *
 * **These are not the acceptance targets, and passing them proves nothing about
 * the pilot.** The brief asks for a scan resolving in under two seconds at p95
 * on the network a barangay actually has. This runs on localhost against an
 * in-memory store, so it measures the floor: the part of the budget the
 * software spends before a single packet crosses a real network.
 *
 * That floor is still worth defending. It answers one question honestly — "is
 * there room in the budget at all?" — and it catches the regression where an
 * added query turns a 20ms resolve into a 900ms one, which on a good laptop
 * still looks instant and on a phone in Bugo does not.
 *
 * Every budget below is deliberately generous: roughly an order of magnitude
 * above what the code does today. A tight budget on a machine also running a
 * production build, a dev server and thirty parallel browsers is a flake
 * generator, and a flaky performance test is one people delete.
 */

/** p95 of a sample, which is what the brief specifies — not the mean. */
function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[Math.max(0, index)]!;
}

async function timed<T>(work: () => Promise<T>): Promise<number> {
  const started = performance.now();
  await work();
  return performance.now() - started;
}

const ADMIN = { "x-identipet-dev-role": "administrator" };

/** A tag that resolves to a real pet, from the seeded fixtures. */
const KNOWN_TAG = "identipet:v1:a1b2c3d4e5f60718293a4b5c6d7e8f90";

test.describe("tag resolution", () => {
  test("resolves well inside the budget, at p95", async ({ request }) => {
    // Warm the route once. The first request to a Next route handler pays for
    // module instantiation, which is a one-off and not what is being measured.
    await request.post("/api/scan/resolve", { headers: ADMIN, data: { payload: KNOWN_TAG } });

    const samples: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      samples.push(
        await timed(async () => {
          const response = await request.post("/api/scan/resolve", {
            headers: ADMIN,
            data: { payload: KNOWN_TAG },
          });
          expect(response.status()).toBe(200);
        }),
      );
    }

    const measured = p95(samples);
    console.log(`  scan resolve p95: ${measured.toFixed(1)}ms over ${samples.length} samples`);

    /*
      600ms locally, against a brief that allows 2000ms end to end on the pilot
      network. The gap is the budget left for the radio, and it is the part
      nobody here can measure.
    */
    expect(measured, "tag resolution has lost its headroom").toBeLessThan(600);
  });
});

test.describe("the screens field staff wait on", () => {
  for (const [name, path, budget] of [
    ["scan", "/scan", 2500],
    ["pet detail", "/pets/d0000000-0000-4000-8000-000000000001", 2500],
    ["owners", "/owners", 2500],
  ] as const) {
    test(`${name} is interactive inside its budget`, async ({ page }) => {
      await page
        .context()
        .addCookies([{ name: "identipet_dev_role", value: "administrator", url: APP_ORIGIN }]);

      await page.goto(path, { waitUntil: "domcontentloaded" });

      /*
        Navigation Timing, read from the browser, rather than wall-clock around
        goto(). It excludes the time Playwright spends starting the navigation,
        which is harness cost and not something a person waits for.
      */
      const timing = await page.evaluate(() => {
        const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
        return {
          ttfb: Math.round(nav.responseStart - nav.requestStart),
          domContentLoaded: Math.round(nav.domContentLoadedEventEnd - nav.startTime),
        };
      });

      console.log(
        `  ${name}: ttfb ${timing.ttfb}ms, DOMContentLoaded ${timing.domContentLoaded}ms`,
      );

      expect(timing.domContentLoaded, `${path} became slow to render`).toBeLessThan(budget);
    });
  }
});

test.describe("the register does not slow down as it grows", () => {
  test("searching stays fast with the seeded data", async ({
    request,
  }: {
    request: APIRequestContext;
  }) => {
    await request.get("/owners?q=Aquino", { headers: ADMIN });

    const samples: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      samples.push(
        await timed(async () => {
          const response = await request.get("/owners?q=Aquino", { headers: ADMIN });
          expect(response.status()).toBe(200);
        }),
      );
    }

    const measured = p95(samples);
    console.log(`  owner search p95: ${measured.toFixed(1)}ms`);

    /*
      Duplicate detection runs a trigram comparison against every household on
      this path. That is fine at pilot scale and is the obvious thing to become
      quadratic later, which is precisely why it has a number attached to it
      now rather than after someone notices.
    */
    expect(measured, "owner search has lost its headroom").toBeLessThan(1500);
  });
});
