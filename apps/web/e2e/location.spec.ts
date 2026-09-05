import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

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

const SEEDED_LON_DISPLAY = "124.630000";
const SEEDED_LAT_DISPLAY = "8.470000";

async function viewAs(page: Page, role: "administrator" | "veterinary_staff" | "field_personnel") {
  await page.context().addCookies([{ name: "identipet_dev_role", value: role, url: APP_ORIGIN }]);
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
    await recordLocation(page, ownerId, "124.631234", "8.512345");

    await viewAs(page, "field_personnel");
    const response = await page.goto(`/owners/${ownerId}`);
    const html = (await response?.text()) ?? "";

    // Not hidden — absent. A client-side bug cannot reveal what was never sent.
    expect(html).not.toContain("124.631234");
    expect(html).not.toContain("8.512345");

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
    await recordLocation(page, ownerId, "124.649876", "8.489012");

    await viewAs(page, "field_personnel");
    await request.post("/api/scan/resolve", {
      headers: { [ROLE_HEADER]: "field_personnel" },
      data: { payload: BANTAY_TOKEN },
    });

    // Scanning Carmela's dog must not reveal an unrelated household.
    const response = await page.goto(`/owners/${ownerId}`);
    const html = (await response?.text()) ?? "";

    expect(html).toContain("recent valid scan");
    expect(html).not.toContain("124.649876");
  });
});

test.describe("capturing a location", () => {
  test("refuses without recorded consent", async ({ page }) => {
    await viewAs(page, "veterinary_staff");
    await page.goto(`/owners/${OWNER_WITH_LOCATION}`);

    await page.getByRole("button", { name: "Enter coordinates" }).click();
    await page.getByLabel("Longitude").fill("124.6999");
    await page.getByLabel("Latitude").fill("8.4611");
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
    await page.getByLabel("Latitude").fill("8.47");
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
    await page.getByLabel("Longitude").fill("124.63");
    await page.getByLabel("Latitude").fill("124.63");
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

    await recordLocation(page, ownerId, "124.635500", "8.474200");

    await expect(page.getByText("124.635500")).toBeVisible();
    // Capturing is not verifying — that is a separate, deliberate step.
    await expect(page.getByText("Not yet verified")).toBeVisible();
  });
});

/**
 * The fix that comes from the device, which nothing exercised until now.
 *
 * Every earlier test in this file reaches the coordinates through "Enter
 * coordinates" and types them, so the whole `useCurrentLocation` branch — the
 * permission handling, the failure messages, and the provenance recorded
 * against the household — shipped untested. That is where it broke in use.
 *
 * Playwright emulates the Geolocation API for real here rather than stubbing
 * it: `permissions` and `geolocation` drive the same `navigator.geolocation`
 * the component calls, so a granted fix is a genuine round trip through the
 * browser's implementation and not through a fake of our own design.
 */
test.describe("a fix taken from the device", () => {
  test.use({
    permissions: ["geolocation"],
    // Somewhere in Cagayan de Oro, and deliberately not a round number: a
    // truncation bug rounding to four places would still show these digits.
    geolocation: { longitude: 124.651234, latitude: 8.482345, accuracy: 9 },
  });

  test("is offered for confirmation and filed as a device reading", async ({
    page,
    request,
  }, testInfo) => {
    const ownerId = await createOwner(request, uniqueLabel(testInfo, "Gps"));

    await viewAs(page, "administrator");
    await page.goto(`/owners/${ownerId}`);
    await page.getByRole("button", { name: "Use current location" }).click();

    // Obtaining a fix is not recording one. The reading is shown for
    // confirmation and consent is still required.
    await expect(page.getByText(/Fix obtained, accurate to about 9 m/)).toBeVisible();

    await page.getByLabel(/household was asked and agreed/).check();
    await page.getByRole("button", { name: "Record location" }).click();

    await expect(page.getByText(/needs verifying/)).toBeVisible();
    await expect(page.getByText("124.651234")).toBeVisible();
    await expect(page.getByText("Device GPS")).toBeVisible();
  });

  test("stays a device reading when the panel is opened to look at it", async ({
    page,
    request,
  }, testInfo) => {
    /*
      The defect this pins down. Provenance used to be decided by whether the
      manual panel happened to be open, so somebody who took a satellite fix
      and then opened the panel merely to READ the numbers had the reading
      filed as a pin they had placed by hand — and `locationSource` goes into
      the audit trail, so that is a false entry in the record kept
      specifically to be trusted. Opening a panel is not editing.
    */
    const ownerId = await createOwner(request, uniqueLabel(testInfo, "GpsLook"));

    await viewAs(page, "administrator");
    await page.goto(`/owners/${ownerId}`);
    await page.getByRole("button", { name: "Use current location" }).click();
    await expect(page.getByText(/Fix obtained/)).toBeVisible();

    await page.getByRole("button", { name: "Enter coordinates" }).click();
    await expect(page.getByLabel("Longitude")).toHaveValue("124.651234");

    await page.getByLabel(/household was asked and agreed/).check();
    await page.getByRole("button", { name: "Record location" }).click();

    await expect(page.getByText(/needs verifying/)).toBeVisible();
    await expect(page.getByText("Device GPS")).toBeVisible();
    await expect(page.getByText("Placed by hand")).toHaveCount(0);
  });

  test("becomes a hand-placed pin once the numbers are retyped", async ({
    page,
    request,
  }, testInfo) => {
    // The other half of the same rule, and the reason it cannot simply be
    // "device_gps whenever a fix was taken": a reading that has been corrected
    // by hand is no longer the reading the satellite gave.
    const ownerId = await createOwner(request, uniqueLabel(testInfo, "GpsEdit"));

    await viewAs(page, "administrator");
    await page.goto(`/owners/${ownerId}`);
    await page.getByRole("button", { name: "Use current location" }).click();
    await expect(page.getByText(/Fix obtained/)).toBeVisible();

    await page.getByRole("button", { name: "Enter coordinates" }).click();
    await page.getByLabel("Longitude").fill("124.640000");

    await page.getByLabel(/household was asked and agreed/).check();
    await page.getByRole("button", { name: "Record location" }).click();

    await expect(page.getByText(/needs verifying/)).toBeVisible();
    await expect(page.getByText("124.640000")).toBeVisible();
    await expect(page.getByText("Placed by hand")).toBeVisible();
  });

  test("says so plainly when the page is not on a secure origin", async ({
    page,
    request,
  }, testInfo) => {
    /*
      Chrome refuses geolocation on an insecure origin and reports it as
      PERMISSION_DENIED with no prompt ever shown, which is indistinguishable
      from a real refusal. Told to "allow it for this site", the person goes
      looking for a switch that does not exist.

      This is not a hypothetical: the NFC step of this pilot has to be run from
      a physical Android phone, and a phone reaches a dev server over the LAN
      as plain http.

      Permission IS granted for this test, so without the secure-origin guard
      the fix succeeds and this assertion fails — which is what makes it a
      test of the guard rather than of the emulator.
    */
    const ownerId = await createOwner(request, uniqueLabel(testInfo, "Insecure"));

    await viewAs(page, "administrator");
    await page.addInitScript(() => {
      Object.defineProperty(window, "isSecureContext", { get: () => false });
    });
    await page.goto(`/owners/${ownerId}`);
    await page.getByRole("button", { name: "Use current location" }).click();

    await expect(page.getByText(/not on a secure origin/)).toBeVisible();
    // And the fallback it names is actually on screen, not behind a button.
    await expect(page.getByLabel("Longitude")).toBeVisible();
  });
});

test.describe("when the browser refuses to report a location", () => {
  // No `permissions` grant, so the API refuses exactly as it does for somebody
  // who has blocked the site.

  test("opens manual entry instead of pointing at a button", async ({
    page,
    request,
  }, testInfo) => {
    /*
      The message has always said "enter the coordinates by hand" while the
      fields it refers to stayed hidden behind a second button with a different
      label. Whoever is standing at the gate has already lost the fix; making
      them work out that "Enter coordinates" is the thing meant is the point at
      which a household stops getting recorded at all.

      Asserted on the shared half of the wording, because which refusal this is
      — blocked in settings, or declined once — legitimately differs between
      engines, and the remedy offered here does not.
    */
    const ownerId = await createOwner(request, uniqueLabel(testInfo, "Refused"));

    await viewAs(page, "administrator");
    await page.goto(`/owners/${ownerId}`);

    await expect(page.getByLabel("Longitude")).toBeHidden();
    await page.getByRole("button", { name: "Use current location" }).click();

    await expect(page.getByText(/enter the coordinates below by hand/)).toBeVisible();
    await expect(page.getByLabel("Longitude")).toBeVisible();

    // And the fallback works: the household is still recorded.
    await page.getByLabel("Longitude").fill("124.633000");
    await page.getByLabel("Latitude").fill("8.469000");
    await page.getByLabel(/household was asked and agreed/).check();
    await page.getByRole("button", { name: "Record location" }).click();

    await expect(page.getByText(/needs verifying/)).toBeVisible();
    await expect(page.getByText("Placed by hand")).toBeVisible();
  });
});
