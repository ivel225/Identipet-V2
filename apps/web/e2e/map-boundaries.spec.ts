import { test, expect, type Page } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

/**
 * The district outlines the map draws under the pins.
 *
 * `barangays.boundary` has existed since migration 002 and nothing read it, so
 * the map drew households on a blank basemap. A pin with no boundary around it
 * answers "where is this household" and not "which barangay is under-covered",
 * which is the question a vaccination round is planned from.
 *
 * ## What is asserted, and what cannot be
 *
 * The ENDPOINT: that it answers, that it is shaped like GeoJSON, that it is
 * gated on the same capability as the map screen, and that it refuses an
 * anonymous caller. Those are the parts that can go wrong invisibly.
 *
 * What is deliberately NOT asserted is that any outline is drawn, because none
 * is: no polygons ship with this project and they are not invented, since these
 * lines decide whether a real household counts as inside the pilot. So the
 * collection is empty here and the layer renders nothing — which is the state
 * the layer will be in until somebody imports real geometry, and therefore the
 * state worth exercising.
 */

type Role = "administrator" | "veterinary_staff" | "field_personnel";

async function viewAs(page: Page, role: Role) {
  await page.context().addCookies([{ name: "identipet_dev_role", value: role, url: APP_ORIGIN }]);
}

test.describe("the barangay boundary endpoint", () => {
  test("answers a signed-in administrator with a FeatureCollection", async ({ page }) => {
    await viewAs(page, "administrator");

    const response = await page.request.get("/api/map/barangays");
    expect(response.status()).toBe(200);

    const body = await response.json();
    expect(body.type).toBe("FeatureCollection");
    expect(Array.isArray(body.features)).toBe(true);

    /*
      Empty, and asserted as empty rather than skipped. If a polygon ever
      appears here without somebody having imported one, it was invented — and
      this is the test that says so.
    */
    expect(body.features).toHaveLength(0);
  });

  test("is refused to somebody who cannot see the map", async ({ page }) => {
    // Field personnel hold no capabilities by default; the map is one of the
    // things they do not get. An endpoint reachable by somebody who cannot
    // open the screen it feeds is a loose end.
    await viewAs(page, "field_personnel");

    const response = await page.request.get("/api/map/barangays");
    expect(response.status()).toBe(403);
  });

  test("is refused to a caller with no session at all", async ({ request }) => {
    /*
      The `request` fixture carries no dev-role cookie, so this is the
      anonymous case. It matters more than it looks: `getViewer()` falls back to
      administrator when nothing is set, which shipped once on two API routes
      and served the whole register to anonymous callers. This route uses
      `getApiViewer`, which has no such default.
    */
    const response = await request.get("/api/map/barangays");
    expect(response.status()).toBe(401);
  });
});

test.describe("the map screen", () => {
  test("keeps drawing households when the outlines are empty", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/map");

    /*
      The boundary fetch failing or returning nothing must not stop the pins.
      The households are the point of the screen; losing the outlines is a
      degraded map, and the component swallows that failure on purpose.
    */
    await expect(page.getByRole("heading", { level: 1, name: /map/i })).toBeVisible();
    await expect(page.getByLabel("Barangay")).toBeVisible();
  });
});
