import { test, expect, type Page } from "@playwright/test";
import { statePath } from "./support/accounts";

/**
 * The budgets, with a network in the way.
 *
 * `e2e/performance.spec.ts` measures the FLOOR: localhost, an in-memory store,
 * nothing between the browser and the server. It answers "is there room in the
 * budget at all", and it is the right test for catching a query that turned a
 * 20ms resolve into a 900ms one.
 *
 * It cannot answer the brief's actual question, which is about a scan
 * resolving in under two seconds at p95 on the network a barangay has. This
 * one gets closer: real PostgreSQL, real policies, and a shaped connection
 * with latency on every round trip — which is what turns "one more request"
 * from free into a quarter of a second.
 *
 * ## What this is NOT
 *
 * It is not a measurement of the pilot's network, and nothing here may be
 * reported as one. Chrome's shaping applies a fixed bandwidth and a fixed
 * round-trip time to a loopback connection. A real municipal link has jitter,
 * packet loss, contention with everyone else in the office, DNS, TLS to a host
 * that is not `localhost`, and a radio that fades when somebody walks behind a
 * wall. Every one of those makes things worse, so these numbers are a floor
 * for the pilot network in the same way the other file is a floor for the
 * software.
 *
 * What it does buy: a change that adds a round trip is invisible on localhost
 * and obvious here, because every round trip now costs the RTT below.
 */

/**
 * Roughly a good 3G / poor 4G link — what a phone at a gate is likely to have,
 * and worse than the office's wired connection. One profile rather than a
 * matrix: a second doubles the runtime and says the same thing about the shape
 * of the code.
 */
const PROFILE = {
  /** Bytes per second: 1.6 Mbit down, 0.75 Mbit up. */
  downloadThroughput: (1.6 * 1024 * 1024) / 8,
  uploadThroughput: (0.75 * 1024 * 1024) / 8,
  /** Milliseconds added to every round trip. This is the part that hurts. */
  latency: 150,
  offline: false,
};

/**
 * Shaping, through the DevTools protocol. Chromium only, which is the browser
 * this suite already runs.
 *
 * It covers what matters, but does not REPORT it honestly, so everything below
 * is measured as wall clock rather than read out of the browser's own timing.
 * Both halves were probed rather than assumed:
 *
 *   * A `fetch` from the page is shaped. 15ms unshaped became 1032ms under a
 *     second of emulated latency.
 *   * A navigation driven by `page.goto` is shaped too: 1321ms under that same
 *     second. But Navigation Timing does not attribute the emulated delay to
 *     the document — `responseStart - requestStart` read 86ms through it — so
 *     reading TTFB or DOMContentLoaded reports a number that cannot exist and
 *     hides the very thing being measured. The first version of this file did
 *     exactly that, and reported a 91ms time-to-first-byte under a 150ms round
 *     trip.
 *
 * A renderer-initiated navigation (`location.assign`) is NOT shaped at all,
 * which is worth knowing before somebody tidies a `page.goto` into one.
 */
async function throttle(page: Page): Promise<void> {
  const client = await page.context().newCDPSession(page);
  await client.send("Network.enable");
  await client.send("Network.emulateNetworkConditions", PROFILE);
}

/** p95 of a sample, which is what the brief specifies — not the mean. */
function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[Math.max(0, index)]!;
}

/** Bantay's tag, the one the documentation quotes. */
const KNOWN_TAG = "identipet:v1:a1b2c3d4e5f60718293a4b5c6d7e8f90";

test.describe("on a shaped connection", () => {
  test.use({ storageState: statePath("veterinary_staff") });
  // Every measurement below waits on a 150ms round trip, several times over.
  test.setTimeout(240_000);

  test("a scan resolves inside the brief's two seconds, at p95", async ({ page }) => {
    await page.goto("/scan");
    await throttle(page);

    /*
      Measured INSIDE the browser, not through Playwright's `request` fixture.
      That fixture makes its calls from Node, which the shaping does not touch
      — it would have reported the unshaped number and called it a pilot
      measurement.
    */
    const samples: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      samples.push(
        await page.evaluate(async (payload) => {
          const started = performance.now();
          const response = await fetch("/api/scan/resolve", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ payload }),
          });
          await response.json();
          return performance.now() - started;
        }, KNOWN_TAG),
      );
    }

    const measured = p95(samples);
    console.log(`  [throttled] scan resolve p95: ${measured.toFixed(0)}ms`);

    /*
      The brief's number, against the closest thing to the pilot network this
      project can produce. It is the whole round trip: the request out, the
      digest looked up against a real database with its policies evaluated, the
      scan recorded, and the answer back.
    */
    expect(measured, "a scan no longer resolves inside the brief's two seconds").toBeLessThan(2000);
  });

  for (const [name, path] of [
    ["the scan screen", "/scan"],
    ["a pet record", "/pets/d0000000-0000-4000-8000-000000000001"],
    ["the owners list", "/owners"],
  ] as const) {
    test(`${name} becomes usable inside its budget`, async ({ page }) => {
      await page.goto("about:blank");
      await throttle(page);

      /*
        Five samples, and `about:blank` between them so each one is a real
        navigation rather than a client-side transition.

        p95 of five is the slowest of the five, deliberately: the first is the
        expensive one — the route's modules instantiate on the server and its
        assets are fetched over the shaped link — and the rest reuse the
        browser's cache, which is what a clerk's second visit of the day
        actually looks like. Reporting the worst keeps the cold load as the
        number this budget defends.
      */
      const samples: number[] = [];
      for (let i = 0; i < 5; i += 1) {
        const started = Date.now();
        await page.goto(path, { waitUntil: "domcontentloaded" });
        samples.push(Date.now() - started);
        await page.goto("about:blank");
      }

      const measured = p95(samples);
      console.log(`  [throttled] ${name}: p95 ${measured}ms  (${samples.join(", ")})`);

      /*
        Roughly five times what these pages measure today (~520ms cold),
        which is headroom for a laptop simultaneously running the database, a
        production server and the browser driving it. A tight number here would
        be a flake generator, and a flaky performance test is one people delete.
        What it catches is the change that adds a round trip — at 150ms each,
        two of those would eat a third of this budget.
      */
      expect(measured, `${path} became slow on a shaped connection`).toBeLessThan(2500);
    });
  }
});
