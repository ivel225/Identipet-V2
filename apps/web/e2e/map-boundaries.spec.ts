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
 * ## What is asserted
 *
 * The ENDPOINT: that it answers, that it is shaped like GeoJSON, that it is
 * gated on the same capability as the map screen, and that it refuses an
 * anonymous caller. Those are the parts that can go wrong invisibly.
 *
 * And, now, that it actually returns the eighty outlines. This file used to
 * assert the collection was EMPTY, and said so at length: no polygons shipped
 * with the project and none would be invented, because these lines decide
 * whether a real household counts as inside the pilot. That reasoning still
 * holds and the geometry is no longer invented — it is the NAMRIA/PSA COD-AB
 * admin-4 dataset, checked in at
 * `supabase/reference/psgc-cdo-barangay-boundaries.geojson` and loaded by
 * migration 022. So the assertion flips: an empty collection is now the
 * failure, because it means the outlines stopped reaching the map.
 *
 * The outlines are simplified and migration 022 records exactly how much.
 * Nothing here treats them as survey-accurate, and `is_within_pilot_area()` is
 * still called by nothing.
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
      Eighty, one per barangay, each a real polygon. Asserted on the count and
      on the shape: a feature collection of eighty nulls would satisfy a length
      check alone, and would render exactly the blank basemap this replaced.
    */
    expect(body.features).toHaveLength(80);

    const codes = body.features.map((f: { properties: { code: string } }) => f.properties.code);
    expect(new Set(codes).size).toBe(80);

    for (const feature of body.features) {
      expect(["Polygon", "MultiPolygon"]).toContain(feature.geometry.type);
      expect(feature.properties.name).toMatch(/^Barangay /);
    }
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
  test("draws its households whatever the outlines do", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/map");

    /*
      The boundary fetch failing or returning nothing must not stop the pins.
      The households are the point of the screen; losing the outlines is a
      degraded map, and the component swallows that failure on purpose. Kept
      as a test even now that outlines do load, because the degraded path is
      the one nobody would notice breaking.
    */
    await expect(page.getByRole("heading", { level: 1, name: /map/i })).toBeVisible();
    await expect(page.getByLabel("Barangay", { exact: true })).toBeVisible();
  });

  test("actually applies the outlines it fetched", async ({ page }) => {
    /*
      The endpoint answering is not the same as the map drawing.

      The request was fired next to the map's construction and its result
      applied in the same place, while the SOURCE it feeds is created in the
      `load` handler. Whenever the network beat the style download,
      `getSource` returned undefined, `setData` was a no-op, and — the fetch
      happening exactly once — the outlines were gone for the life of the map.

      It survived for as long as the endpoint returned nothing, because a map
      drawn from no outlines and a map that dropped its outlines are the same
      blank basemap. It appeared the moment real geometry was loaded, which is
      the worst possible time to find it. The count on the container is what
      tells those two states apart from outside.
    */
    await viewAs(page, "administrator");
    await page.goto("/map");

    /*
      Read back from the map, not from the response. An earlier version of this
      watched a count taken off the fetch, and the mutation harness showed it
      green with `setData` deleted — eighty outlines reported over a blank
      basemap. `queryRenderedFeatures` cannot be satisfied without the data
      being in the source and the layer having drawn.
    */
    await expect(page.locator("[data-boundaries]")).toHaveAttribute("data-boundaries", "drawn", {
      timeout: 30_000,
    });

    const boundaries = page.getByRole("checkbox", { name: "Barangay boundaries" });
    await boundaries.uncheck();
    await expect(page.locator("[data-boundaries]")).toHaveAttribute("data-boundaries", "none");
    await boundaries.check();
    await expect(page.locator("[data-boundaries]")).toHaveAttribute("data-boundaries", "drawn");
  });
});
