import { test, expect } from "@playwright/test";
import { DEV_ORIGIN } from "./support/origins";

/**
 * Server and client must render the same thing.
 *
 * This is the one spec that runs against `next dev` rather than a production
 * build, and it has to, because **production cannot see this defect**.
 *
 * React patches a hydration mismatch silently in a production build: it throws
 * away the server's markup for that subtree and re-renders on the client, with
 * no console error. The route sweep was run against a deliberately planted
 * mismatch — a client component rendering `typeof window === "undefined"` — and
 * passed. In development React reports the same mismatch loudly, with a diff.
 *
 * The cost of a mismatch is not theoretical. The subtree is discarded and
 * rebuilt, so content flickers, focus and scroll position can be lost, and
 * whatever the server computed is thrown away. In this app the scan panel uses
 * `useSyncExternalStore` for exactly this reason — Web NFC availability is a
 * fact about the device that the server cannot know — and nothing guarded that
 * choice until this existed.
 *
 * Runs on one project. A mismatch is a property of the render, not the
 * viewport.
 */

const ROUTES = [
  "/",
  "/scan",
  "/pets",
  "/pets/d0000000-0000-4000-8000-000000000001",
  "/pets/new",
  "/owners",
  "/owners/c0000000-0000-4000-8000-000000000001",
  "/owners/new",
  "/map",
  "/reports",
  "/audit",
  "/users",
];

/** React's wording has changed across versions; match the stable parts. */
const HYDRATION = /hydrat|didn't match|did not match|server rendered HTML/i;

test.describe("server and client agree", () => {
  for (const path of ROUTES) {
    test(`${path} hydrates without a mismatch`, async ({ page }) => {
      const mismatches: string[] = [];

      page.on("console", (message) => {
        if (message.type() !== "error" && message.type() !== "warning") return;
        const text = message.text();
        if (HYDRATION.test(text)) mismatches.push(text.slice(0, 300));
      });
      page.on("pageerror", (error) => {
        const text = String(error);
        if (HYDRATION.test(text)) mismatches.push(text.slice(0, 300));
      });

      await page
        .context()
        .addCookies([{ name: "identipet_dev_role", value: "administrator", url: DEV_ORIGIN }]);

      await page.goto(path, { waitUntil: "networkidle" });
      // Hydration is reported after the client render, which networkidle does
      // not wait for on a page whose data has already arrived.
      await page.waitForTimeout(600);

      expect(mismatches, `${path} rendered differently on the server and the client`).toEqual([]);
    });
  }
});
