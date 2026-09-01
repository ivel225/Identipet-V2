import { test, expect, type APIRequestContext, type Page } from "@playwright/test";

/**
 * Household location and the exact-location privacy rule.
 *
 * The acceptance target is "no exact household point in anonymous or
 * unauthorised results". The strongest way to assert that is on the raw HTML:
 * the coordinates must not be in the response at all, not merely hidden by CSS
 * or omitted from the rendered text.
 *
 * ISOLATION NOTE. Every Field Personnel session in the suite is the same
 * seeded profile, and a successful scan grants that profile access to the
 * scanned household for an hour. So a "cannot see it" test must not use a
 * household any other test might scan. These tests therefore create an owner
 * with NO pets: with no pets there is nothing to scan, so access can never be
 * granted by a neighbouring test.
 */

const ROLE_HEADER = "x-identipet-dev-role";
const ADMIN = { [ROLE_HEADER]: "administrator" };

// Carmela Aquino, seeded with a household location, and her dog Bantay.
const OWNER_WITH_LOCATION = "c0000000-0000-4000-8000-000000000001";
const BANTAY_TOKEN = "a1b2c3d4e5f60718293a4b5c6d7e8f90";

const SEEDED_LON_DISPLAY = "120.980000";
const SEEDED_LAT_DISPLAY = "14.600000";

async function viewAs(page: Page, role: "administrator" | "veterinary_staff" | "field_personnel") {
  await page
    .context()
    .addCookies([{ name: "identipet_dev_role", value: role, url: "http://localhost:3000" }]);
}

function uniqueLabel(testInfo: { testId: string }, prefix: string) {
  return `${prefix}${testInfo.testId.replace(/[^a-zA-Z0-9]/g, "").slice(-5)}${Math.random()
    .toString(36)
    .slice(2, 7)}`;
}

async function createOwner(request: APIRequestContext, lastName: string): Promise<string> {
  const created = await request.post("/api/sync", {
    headers: ADMIN,
    data: {
      operations: [
        {
          clientOperationId: crypto.randomUUID(),
          entity: "owner_draft",
          capturedAt: 1_756_000_000_000,
          payload: {
            firstName: "Loc",
            middleName: "",
            lastName,
            contactNumber: "",
            email: "",
            addressLine: "",
            barangayId: "",
          },
        },
      ],
    },
  });
  return (await created.json()).outcomes[0].entityId;
}

/** Records a location on an owner, as an administrator, through the UI. */
async function recordLocation(
  page: Page,
  ownerId: string,
  longitude: string,
  latitude: string,
): Promise<void> {
  await viewAs(page, "administrator");
  await page.goto(`/owners/${ownerId}`);
  await page.getByRole("button", { name: "Enter coordinates" }).click();
  await page.getByLabel("Longitude").fill(longitude);
  await page.getByLabel("Latitude").fill(latitude);
  await page.getByLabel(/household was asked and agreed/).check();
  await page.getByRole("button", { name: "Record location" }).click();
  await expect(page.getByText(/needs verifying/)).toBeVisible();
}

test.describe("exact location is gated", () => {
  test("veterinary staff hold the capability and see coordinates", async ({ page }) => {
    await viewAs(page, "veterinary_staff");
    await page.goto(`/owners/${OWNER_WITH_LOCATION}`);

    await expect(page.getByText(SEEDED_LON_DISPLAY)).toBeVisible();
    await expect(page.getByText(SEEDED_LAT_DISPLAY)).toBeVisible();
  });

  test("field personnel get NO coordinates in the HTML at all", async ({
    page,
    request,
  }, testInfo) => {
    // A petless household: unreachable by any scan, so this cannot be
    // unlocked by another test running in parallel.
    const ownerId = await createOwner(request, uniqueLabel(testInfo, "NoPets"));
    await recordLocation(page, ownerId, "121.031234", "14.712345");

    await viewAs(page, "field_personnel");
    const response = await page.goto(`/owners/${ownerId}`);
    const html = (await response?.text()) ?? "";

    // Not hidden — absent. A client-side bug cannot reveal what was never sent.
    expect(html).not.toContain("121.031234");
    expect(html).not.toContain("14.712345");

    await expect(
      page.getByText(/requires either the exact-location permission or a recent valid scan/),
    ).toBeVisible();
  });

  test("a recent valid scan grants access to that household", async ({ page, request }) => {
    await viewAs(page, "field_personnel");

    const scan = await request.post("/api/scan/resolve", {
      headers: { [ROLE_HEADER]: "field_personnel" },
      data: { payload: BANTAY_TOKEN },
    });
    expect((await scan.json()).result).toBe("known");

    await page.goto(`/owners/${OWNER_WITH_LOCATION}`);
    await expect(page.getByText(/because you recently scanned one of their pets/)).toBeVisible();
    await expect(page.getByText(SEEDED_LAT_DISPLAY)).toBeVisible();
  });

  test("scanning one household does not unlock a different one", async ({
    page,
    request,
  }, testInfo) => {
    const ownerId = await createOwner(request, uniqueLabel(testInfo, "Other"));
    await recordLocation(page, ownerId, "121.049876", "14.789012");

    await viewAs(page, "field_personnel");
    await request.post("/api/scan/resolve", {
      headers: { [ROLE_HEADER]: "field_personnel" },
      data: { payload: BANTAY_TOKEN },
    });

    // Scanning Carmela's dog must not reveal an unrelated household.
    const response = await page.goto(`/owners/${ownerId}`);
    const html = (await response?.text()) ?? "";

    expect(html).toContain("recent valid scan");
    expect(html).not.toContain("121.049876");
  });
});

test.describe("capturing a location", () => {
  test("refuses without recorded consent", async ({ page }) => {
    await viewAs(page, "veterinary_staff");
    await page.goto(`/owners/${OWNER_WITH_LOCATION}`);

    await page.getByRole("button", { name: "Enter coordinates" }).click();
    await page.getByLabel("Longitude").fill("120.9999");
    await page.getByLabel("Latitude").fill("14.6111");
    // Consent checkbox deliberately left unticked.
    await page.getByRole("button", { name: "Record location" }).click();

    await expect(
      page.getByText("The household must agree before their location is recorded"),
    ).toBeVisible();
  });

  test("rejects an out-of-range longitude", async ({ page }) => {
    await viewAs(page, "veterinary_staff");
    await page.goto(`/owners/${OWNER_WITH_LOCATION}`);

    await page.getByRole("button", { name: "Enter coordinates" }).click();
    await page.getByLabel("Longitude").fill("200");
    await page.getByLabel("Latitude").fill("14.6");
    await page.getByLabel(/household was asked and agreed/).check();
    await page.getByRole("button", { name: "Record location" }).click();

    await expect(page.getByText("Longitude must be between -180 and 180")).toBeVisible();
  });

  test("rejects a latitude beyond the poles", async ({ page }) => {
    await viewAs(page, "veterinary_staff");
    await page.goto(`/owners/${OWNER_WITH_LOCATION}`);

    await page.getByRole("button", { name: "Enter coordinates" }).click();
    // What a transposed pair looks like: a longitude sitting in the latitude
    // slot. Only caught because latitude is range-checked separately.
    await page.getByLabel("Longitude").fill("120.98");
    await page.getByLabel("Latitude").fill("120.98");
    await page.getByLabel(/household was asked and agreed/).check();
    await page.getByRole("button", { name: "Record location" }).click();

    await expect(page.getByText("Latitude must be between -90 and 90")).toBeVisible();
  });

  test("records a manually entered point and marks it unverified", async ({
    page,
    request,
  }, testInfo) => {
    const ownerId = await createOwner(request, uniqueLabel(testInfo, "Manual"));

    await viewAs(page, "administrator");
    await page.goto(`/owners/${ownerId}`);
    await expect(page.getByText("No household location has been captured yet.")).toBeVisible();

    await recordLocation(page, ownerId, "120.975500", "14.604200");

    await expect(page.getByText("120.975500")).toBeVisible();
    // Capturing is not verifying — that is a separate, deliberate step.
    await expect(page.getByText("Not yet verified")).toBeVisible();
  });
});
