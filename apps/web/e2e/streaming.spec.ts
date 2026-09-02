import { test, expect } from "@playwright/test";

/**
 * The list pages show something before their data arrives.
 *
 * Every route in this application is `force-dynamic`, because the CSP nonce
 * requires it. So every navigation is a server round trip, and without a
 * Suspense boundary Next holds the PREVIOUS page on screen until the whole
 * payload lands — a tap that appears to do nothing at all. Imperceptible on a
 * laptop against an in-memory store; on the network this pilot actually runs
 * on, it is the failure the brief's two-second budget exists to prevent.
 *
 * `ListSkeleton` had been written for exactly this and wired to nothing: no
 * `Suspense`, no `loading.tsx`, no reference anywhere in the application.
 *
 * ## Why this reads the raw stream instead of racing the browser
 *
 * The obvious test — throttle the network and look for the skeleton — is a
 * race, and a flaky test is one people delete. Streaming SSR settles it
 * deterministically: React emits the fallback into the shell and the resolved
 * content later in the same response, so their BYTE ORDER is a fact about the
 * document rather than about timing. Remove the boundary and the skeleton
 * stops being emitted at all.
 */

const CASES = [
  {
    route: "/owners",
    header: "Registered households",
    /** Text that only appears once the awaited data has resolved. */
    resolved: "owners",
  },
  {
    route: "/pets",
    header: "Registered animals",
    resolved: "pets",
  },
  {
    /*
      Two independent boundaries on this one — the audit trail and the scan
      history are separate reads, so a single boundary around both would hold
      whichever finished first hostage to the slower one. The audit trail is
      also the section that grows without bound: every registration,
      correction, tag change and export adds a row.
    */
    route: "/audit",
    header: "Who changed what",
    resolved: "Scan history",
  },
] as const;

test.describe("list pages stream a skeleton first", () => {
  for (const { route, header, resolved } of CASES) {
    test(`${route} sends the skeleton ahead of its records`, async ({ request }) => {
      const response = await request.get(route, {
        headers: { "x-identipet-dev-role": "administrator" },
      });
      expect(response.status()).toBe(200);

      const html = await response.text();

      const headerAt = html.indexOf(header);
      const skeletonAt = html.indexOf("Loading…");
      const resolvedAt = html.lastIndexOf(resolved);

      expect(headerAt, `${route} did not render its header`).toBeGreaterThan(-1);

      /*
        The assertion that fails when the Suspense boundary is removed. With no
        boundary the whole page is one blocking render, the fallback is never
        emitted, and this is -1.
      */
      expect(
        skeletonAt,
        `${route} sent no loading skeleton — the Suspense boundary is missing, so a slow ` +
          "navigation shows the previous page instead",
      ).toBeGreaterThan(-1);

      // Shell first, then the data. Reversed would mean the page blocked on
      // its query before sending anything, which is the state being fixed.
      expect(skeletonAt, `${route} sent the skeleton after its records`).toBeLessThan(resolvedAt);
      expect(headerAt, `${route} sent the skeleton before its own header`).toBeLessThan(skeletonAt);
    });
  }
});

test.describe("the skeleton is announced, not just drawn", () => {
  test("it carries a busy state and a text alternative", async ({ request }) => {
    /*
      A skeleton is decoration to a screen reader unless it says something. A
      person who cannot see the shimmering bars otherwise gets silence between
      pressing Search and the results arriving, which is indistinguishable from
      the search having failed.
    */
    const html = await (
      await request.get("/owners", { headers: { "x-identipet-dev-role": "administrator" } })
    ).text();

    const skeletonAt = html.indexOf("Loading…");
    expect(skeletonAt).toBeGreaterThan(-1);

    // Look at the markup immediately around the fallback rather than the whole
    // document, so an aria-busy somewhere else cannot satisfy this.
    const around = html.slice(Math.max(0, skeletonAt - 600), skeletonAt + 200);
    expect(around, "the skeleton is not marked busy").toContain('aria-busy="true"');
    expect(around, "the skeleton is not a live region").toContain('aria-live="polite"');
  });
});
