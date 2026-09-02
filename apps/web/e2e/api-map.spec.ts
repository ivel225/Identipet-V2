import { test, expect, type Page } from "@playwright/test";
import { CDO_STREETS } from "../src/lib/data/fixtures";
import { APP_ORIGIN } from "./support/origins";

/**
 * The household map data endpoint.
 *
 * This is the one request that can return many households' precise
 * coordinates at once, so the tests here are mostly about what it REFUSES.
 */

const PATH = "/api/map/households";
// A box comfortably containing the seeded pilot points.
// A bounding box around Cagayan de Oro City, the pilot area.
const BOX = "west=124.5&south=8.4&east=124.8&north=8.6";

async function viewAs(page: Page, role: "administrator" | "veterinary_staff" | "field_personnel") {
  await page.context().addCookies([{ name: "identipet_dev_role", value: role, url: APP_ORIGIN }]);
}

test.describe("refusals", () => {
  test("an unbounded request is rejected, not answered with everything", async ({ page }) => {
    await viewAs(page, "administrator");
    const response = await page.request.get(PATH);

    // Returning the whole register for a request with no viewport is a bulk
    // export of every household's coordinates behind one URL.
    expect(response.status()).toBe(400);
    expect((await response.json()).error).toBe("invalid_bounds");
  });

  test("a partial bounding box is rejected", async ({ page }) => {
    await viewAs(page, "administrator");
    const response = await page.request.get(`${PATH}?west=124.5&south=8.4`);
    expect(response.status()).toBe(400);
  });

  test("an inverted bounding box is rejected", async ({ page }) => {
    await viewAs(page, "administrator");
    const response = await page.request.get(`${PATH}?west=124.5&south=8.6&east=124.8&north=8.4`);
    expect(response.status()).toBe(400);
  });

  test("field personnel are refused outright", async ({ page }) => {
    await viewAs(page, "field_personnel");
    const response = await page.request.get(`${PATH}?${BOX}`);

    expect(response.status()).toBe(403);

    // WHICH refusal, not just that there was one. The endpoint has two 403
    // gates — map access and exact-location access — and field personnel fail
    // both, so asserting only the status lets either gate be deleted without
    // a test noticing. Mutation-checked: see scripts/mutations.json.
    expect((await response.json()).message).toContain("access to the household map");

    // And nothing leaks in the refusal body.
    expect(await response.text()).not.toContain("124.63");
  });

  test("the map page itself refuses field personnel", async ({ page }) => {
    await viewAs(page, "field_personnel");
    await page.goto("/map");
    await expect(page.getByRole("heading", { name: "You do not have access" })).toBeVisible();
  });
});

test.describe("authorised responses", () => {
  test("returns GeoJSON with longitude first", async ({ page }) => {
    await viewAs(page, "administrator");
    const response = await page.request.get(`${PATH}?${BOX}`);

    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toContain("no-store");

    const body = await response.json();
    expect(body.type).toBe("FeatureCollection");
    expect(body.features.length).toBeGreaterThan(0);

    const [lon, lat] = body.features[0].geometry.coordinates;
    // Pilot area: longitude ~124.6, latitude ~8.5. If these were transposed the
    // latitude would exceed 90 and the point would land in the Arabian Sea.
    expect(lon).toBeGreaterThan(100);
    expect(lat).toBeLessThan(90);
  });

  test("carries a summary only — no contact details", async ({ page }) => {
    await viewAs(page, "administrator");
    const response = await page.request.get(`${PATH}?${BOX}`);
    const raw = await response.text();

    // The popup shows a summary. Contact details require opening the record,
    // where entitlement is checked again.
    expect(raw).not.toContain("555 0101");
    expect(raw).not.toContain("@example.test");

    // Every street the fixtures use, imported rather than written out. This
    // assertion previously named a street the fixtures had stopped using, so
    // it passed by asserting the absence of a string that existed nowhere.
    for (const street of CDO_STREETS) {
      expect(raw, `the map response must not carry the household address`).not.toContain(street);
    }

    const props = (await response.json()).features[0].properties;
    expect(props).toHaveProperty("ownerName");
    expect(props).toHaveProperty("petCount");
    expect(props).not.toHaveProperty("contactNumber");
    expect(props).not.toHaveProperty("email");
    expect(props).not.toHaveProperty("addressLine");
  });

  test("excludes households outside the viewport", async ({ page }) => {
    await viewAs(page, "administrator");

    // A box over open ocean far from the pilot area.
    const response = await page.request.get(`${PATH}?west=-40&south=-30&east=-39&north=-29`);
    const body = await response.json();
    expect(body.features).toHaveLength(0);
  });

  test("filters by registration status", async ({ page }) => {
    await viewAs(page, "administrator");

    const all = await (await page.request.get(`${PATH}?${BOX}`)).json();
    const verified = await (await page.request.get(`${PATH}?${BOX}&status=verified`)).json();

    expect(verified.features.length).toBeLessThanOrEqual(all.features.length);
    for (const feature of verified.features) {
      expect(feature.properties.registrationStatus).toBe("verified");
    }
  });

  test("filters by species", async ({ page }) => {
    await viewAs(page, "administrator");
    const cats = await (await page.request.get(`${PATH}?${BOX}&species=cat`)).json();

    for (const feature of cats.features) {
      expect(feature.properties.species).toContain("cat");
    }
  });

  test("veterinary staff hold both entitlements and get data", async ({ page }) => {
    await viewAs(page, "veterinary_staff");
    const response = await page.request.get(`${PATH}?${BOX}`);
    expect(response.status()).toBe(200);
    expect((await response.json()).features.length).toBeGreaterThan(0);
  });
});
