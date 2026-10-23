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

async function createOwner(
  request: APIRequestContext,
  lastName: string,
  barangayId = "",
): Promise<string> {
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
            barangayId,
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
 * A pin placed while the household is being registered.
 *
 * The registration form used to say the location was captured elsewhere, and
 * it was: register, open the record, find the capture panel. This is the case
 * that flow had no answer for — a clerk who already knows which house it is.
 *
 * It is OPTIONAL, and that is the property worth guarding. Every other test in
 * this file registers households without touching it, so a regression that
 * made the section compulsory would break far more than these three.
 */
test.describe("registering a household with a pin", () => {
  async function fillRequired(page: Page, last: string) {
    await page.getByLabel("First name").fill("Rosario");
    await page.getByLabel("Last name").fill(last);
  }

  test("is offered to staff who may see exact locations, and not to field personnel", async ({
    page,
  }) => {
    await viewAs(page, "veterinary_staff");
    await page.goto("/owners/new");
    await expect(page.getByRole("button", { name: "Place a pin on the map" })).toBeVisible();

    /*
      Field personnel earn exact-location access per household through a scan.
      A household being registered has no pets to scan, so there is nothing to
      earn it on and the database would refuse the write — offering the section
      would be a promise the next screen breaks.
    */
    await viewAs(page, "field_personnel");
    await page.goto("/owners/new");
    await expect(page.getByRole("button", { name: "Place a pin on the map" })).toHaveCount(0);
    await expect(page.getByText("Household location is captured separately")).toBeVisible();
  });

  test("registers the household without one, which is the normal case", async ({
    page,
  }, testInfo) => {
    const last = uniqueLabel(testInfo, "Nopin");
    await viewAs(page, "administrator");
    await page.goto("/owners/new");

    await fillRequired(page, last);
    // The section is left alone entirely.
    await page.getByRole("button", { name: "Register owner" }).click();

    await expect(page).toHaveURL(/\/owners\/[0-9a-f-]{36}$/);
    await expect(page.getByText("No household location has been captured yet.")).toBeVisible();
  });

  test("records a pin placed on the map, with consent", async ({ page }, testInfo) => {
    const last = uniqueLabel(testInfo, "Pinned");
    await viewAs(page, "administrator");
    await page.goto("/owners/new");
    await fillRequired(page, last);

    await page.getByRole("button", { name: "Place a pin on the map" }).click();

    // The map is loaded on demand, so it is not in the document until now.
    const canvas = page.locator("canvas.maplibregl-canvas");
    await expect(canvas).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(2500);

    /*
      Clicked through the locator, not through `page.mouse`. A bounding box is
      in PAGE coordinates and the mouse works in VIEWPORT ones, so on a form
      this long the centre of the map is below the fold and the raw click lands
      on nothing at all. The locator scrolls it into view first.
    */
    await canvas.click({ position: { x: 300, y: 150 } });

    // The pin reads back as numbers, because the map can be closed again.
    await expect(page.getByText(/Placed by hand at \d+\.\d{6}, \d+\.\d{6}/)).toBeVisible();

    await page.getByLabel(/household was asked and agreed/).check();
    await page.getByRole("button", { name: "Register owner" }).click();

    await expect(page).toHaveURL(/\/owners\/[0-9a-f-]{36}$/);
    /*
      Filed as a manual pin, which is what it is. Nothing measured this point,
      so the register must not claim a satellite saw the house — and the
      accuracy stays blank rather than being invented.
    */
    await expect(page.getByText("Placed by hand")).toBeVisible();
    await expect(page.getByText("No household location has been captured yet.")).toHaveCount(0);
  });

  test("records coordinates typed by hand, without the map", async ({ page }, testInfo) => {
    const last = uniqueLabel(testInfo, "Typed");
    await viewAs(page, "administrator");
    await page.goto("/owners/new");
    await fillRequired(page, last);

    /*
      The map is a pointing device, and pointing is not available to everyone.
      This path never mounts it: what a keyboard user types takes the same
      route to the same hidden fields as a dropped pin.
    */
    await page.getByRole("button", { name: "Enter coordinates" }).click();
    await page.getByLabel("Longitude").fill("124.635500");
    await page.getByLabel("Latitude").fill("8.474200");
    await expect(page.getByText(/Placed by hand at 8\.474200, 124\.635500/)).toBeVisible();

    await page.getByLabel(/household was asked and agreed/).check();
    await page.getByRole("button", { name: "Register owner" }).click();

    await expect(page).toHaveURL(/\/owners\/[0-9a-f-]{36}$/);
    await expect(page.getByText("124.635500")).toBeVisible();
    await expect(page.getByText("Placed by hand")).toBeVisible();
  });

  test("rejects coordinates outside the world", async ({ page }, testInfo) => {
    await viewAs(page, "administrator");
    await page.goto("/owners/new");
    await fillRequired(page, uniqueLabel(testInfo, "Outofrange"));

    await page.getByRole("button", { name: "Enter coordinates" }).click();
    // A transposed pair: a longitude sitting in the latitude slot. Only caught
    // because latitude is range-checked separately.
    await page.getByLabel("Longitude").fill("124.63");
    await page.getByLabel("Latitude").fill("124.63");
    await page.getByLabel(/household was asked and agreed/).check();
    await page.getByRole("button", { name: "Register owner" }).click();

    await expect(page.getByText("Latitude must be between -90 and 90")).toBeVisible();
    await expect(page).toHaveURL(/\/owners\/new$/);
  });

  test("refuses a pin with no consent, and registers nothing", async ({ page }, testInfo) => {
    const last = uniqueLabel(testInfo, "Noconsent");
    await viewAs(page, "administrator");
    await page.goto("/owners/new");
    await fillRequired(page, last);

    await page.getByRole("button", { name: "Place a pin on the map" }).click();
    const canvas = page.locator("canvas.maplibregl-canvas");
    await expect(canvas).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(2500);
    /*
      Clicked through the locator, not through `page.mouse`. A bounding box is
      in PAGE coordinates and the mouse works in VIEWPORT ones, so on a form
      this long the centre of the map is below the fold and the raw click lands
      on nothing at all. The locator scrolls it into view first.
    */
    await canvas.click({ position: { x: 300, y: 150 } });
    await expect(page.getByText(/Placed by hand at \d+\.\d{6}, \d+\.\d{6}/)).toBeVisible();

    // Consent deliberately left unticked.
    await page.getByRole("button", { name: "Register owner" }).click();

    await expect(
      page.getByText("The household must agree before their location is recorded"),
    ).toBeVisible();
    /*
      Still on the form, and nothing created. The pin is checked BEFORE the
      household is written for exactly this reason: a half-registered
      household with an error about a field on the previous screen is how
      somebody ends up with two records for one family.
    */
    await expect(page).toHaveURL(/\/owners\/new$/);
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

  test("draws the reading's accuracy on the map", async ({ page, request }, testInfo) => {
    /*
      Read back from the map, not from the component's state: the circle's
      source only exists after the style loads, and data applied before that
      is dropped for the life of the map. `household-map.tsx` shipped exactly
      that bug, and a check on the data could not see it.
    */
    const ownerId = await createOwner(request, uniqueLabel(testInfo, "GpsCircle"));

    await viewAs(page, "administrator");
    await page.goto(`/owners/${ownerId}`);
    await page.getByRole("button", { name: "Use current location" }).click();
    await expect(page.getByText(/Fix obtained/)).toBeVisible();

    await page.getByRole("button", { name: "Place a pin on the map" }).click();
    await expect(page.getByTestId("location-picker-map")).toHaveAttribute(
      "data-accuracy-circle",
      "drawn",
      { timeout: 30_000 },
    );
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

test.describe("a coarse fix", () => {
  test.use({
    permissions: ["geolocation"],
    // Past POOR_FIX_ACCURACY_M: a reading taken under a roof.
    geolocation: { longitude: 124.651234, latitude: 8.482345, accuracy: 250 },
  });

  test("is announced as a warning, not a success", async ({ page, request }, testInfo) => {
    const ownerId = await createOwner(request, uniqueLabel(testInfo, "GpsCoarse"));

    await viewAs(page, "administrator");
    await page.goto(`/owners/${ownerId}`);
    await page.getByRole("button", { name: "Use current location" }).click();

    const fix = page.getByRole("status").filter({ hasText: "Fix obtained" });
    await expect(fix).toHaveAttribute("data-fix-quality", "poor");
    await expect(fix).toContainText("Step outside");
  });
});

test.describe("a point checked against the household's record", () => {
  // Barangay Carmen, in the fixtures register.
  const CARMEN = "b1000000-0000-4000-8000-000000000001";

  test("warns when it falls outside the household's barangay, and still saves it", async ({
    page,
    request,
  }, testInfo) => {
    const ownerId = await createOwner(request, uniqueLabel(testInfo, "PinBrgy"), CARMEN);

    await viewAs(page, "administrator");
    await page.goto(`/owners/${ownerId}`);
    await page.getByRole("button", { name: "Enter coordinates" }).click();

    // Inside Carmen: nothing to say.
    await page.getByLabel("Longitude").fill("124.63");
    await page.getByLabel("Latitude").fill("8.47");
    await expect(page.getByTestId("pin-advice")).toHaveCount(0);

    // Across the river in Lapasan, about two kilometres out.
    await page.getByLabel("Longitude").fill("124.66");
    await page.getByLabel("Latitude").fill("8.48");
    await expect(page.getByTestId("pin-advice")).toContainText("outside Barangay Carmen");

    /*
      Advice, not a refusal. The outlines are the national dataset's, not a
      survey, and a household on a boundary street must be recordable.
    */
    await page.getByLabel(/household was asked and agreed/).check();
    await page.getByRole("button", { name: "Record location" }).click();
    await expect(page.getByText(/needs verifying/)).toBeVisible();

    // And the saved point keeps saying so to the next person who opens it.
    await page.reload();
    await expect(page.getByTestId("pin-advice")).toContainText("outside Barangay Carmen");
  });

  test("warns when it falls outside the city", async ({ page, request }, testInfo) => {
    const ownerId = await createOwner(request, uniqueLabel(testInfo, "PinCity"));

    await viewAs(page, "administrator");
    await page.goto(`/owners/${ownerId}`);
    await page.getByRole("button", { name: "Enter coordinates" }).click();

    // Macajalar Bay, north of the coast.
    await page.getByLabel("Longitude").fill("124.65");
    await page.getByLabel("Latitude").fill("8.56");
    await expect(page.getByTestId("pin-advice")).toContainText("outside Cagayan de Oro");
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

/**
 * Placing the pin on the map.
 *
 * The third way to answer "where is this house", and the one PLAN.md chunk 16
 * called for and nothing built. A device fix needs the phone to be at the
 * house; typing coordinates needs somebody to already have them in decimal
 * degrees, in the right order. Neither describes a clerk at a counter with a
 * household in front of them describing where they live.
 *
 * These assert on the values that get SUBMITTED, not on where the pin looks
 * like it is. A pin on a canvas is not something a test can read, and the
 * question that matters is what reaches the register.
 */
test.describe("placing the pin on the map", () => {
  test("writes a point into the fields that get submitted", async ({ page, request }, testInfo) => {
    const ownerId = await createOwner(request, uniqueLabel(testInfo, "Pin"));

    await viewAs(page, "administrator");
    await page.goto(`/owners/${ownerId}`);
    await page.getByRole("button", { name: "Place a pin on the map" }).click();

    // The picker's own readiness signal, which does not wait on the basemap —
    // the coordinates are the map's, not the picture's.
    await expect(page.getByText(/Tap the map to place the pin/)).toBeVisible({ timeout: 30_000 });

    const canvas = page.locator('[data-testid="location-picker-map"] canvas').first();
    await canvas.click({ position: { x: 160, y: 120 } });

    await expect(page.getByText(/Pin placed at /)).toBeVisible();

    /*
      A click anywhere on this map has to land inside the pilot envelope,
      because the map cannot be panned outside it and the picker clamps on top
      of that. Asserted as a range rather than an exact pair: the projection
      decides the pair, and a test that pins it down would be asserting
      MapLibre's arithmetic rather than this feature.
    */
    const longitude = Number(await page.getByLabel("Longitude").inputValue());
    const latitude = Number(await page.getByLabel("Latitude").inputValue());
    expect(longitude).toBeGreaterThan(124.35);
    expect(longitude).toBeLessThan(125.05);
    expect(latitude).toBeGreaterThan(8.15);
    expect(latitude).toBeLessThan(8.75);
  });

  test("is recorded as hand-placed, and invents no accuracy", async ({
    page,
    request,
  }, testInfo) => {
    /*
      Both halves matter. A pin filed as "Device GPS" would put a false
      statement in the audit trail; a pin carrying an accuracy figure would put
      a false one in the record itself, and "±10 m" survives into planning as
      though something measured it. A dropped pin has no accuracy, so it
      submits none.
    */
    const ownerId = await createOwner(request, uniqueLabel(testInfo, "PinSrc"));

    await viewAs(page, "administrator");
    await page.goto(`/owners/${ownerId}`);
    await page.getByRole("button", { name: "Place a pin on the map" }).click();
    await expect(page.getByText(/Tap the map to place the pin/)).toBeVisible({ timeout: 30_000 });

    await page
      .locator('[data-testid="location-picker-map"] canvas')
      .first()
      .click({ position: { x: 120, y: 90 } });
    await expect(page.getByText(/Pin placed at /)).toBeVisible();

    await page.getByLabel(/household was asked and agreed/).check();
    await page.getByRole("button", { name: "Record location" }).click();

    await expect(page.getByText(/needs verifying/)).toBeVisible();
    await expect(page.getByText("Placed by hand")).toBeVisible();
    await expect(page.getByText("Device GPS")).toHaveCount(0);
    await expect(page.getByText("Unknown")).toBeVisible();
  });

  test("does not ship the map to people who never open it", async ({ page, request }, testInfo) => {
    /*
      MapLibre is the largest thing this app can pull down, and an owner's
      record is opened dozens of times a day for reasons unrelated to where the
      house is. If the renderer arrived with every one of those visits, the
      cost of this feature would fall on the people not using it — over a
      municipal connection, on whatever handset the field team was issued.
    */
    const ownerId = await createOwner(request, uniqueLabel(testInfo, "PinLazy"));

    const scripts: string[] = [];
    page.on("request", (r) => {
      if (r.resourceType() === "script") scripts.push(r.url());
    });

    await viewAs(page, "administrator");
    await page.goto(`/owners/${ownerId}`);
    await expect(page.getByRole("button", { name: "Place a pin on the map" })).toBeVisible();
    await page.waitForTimeout(1000);

    const before = scripts.length;
    expect(scripts.some((u) => u.includes("maplibre"))).toBe(false);

    // And it does arrive once somebody asks for it, so the assertion above is
    // about laziness rather than about the map being absent altogether.
    await page.getByRole("button", { name: "Place a pin on the map" }).click();
    await expect(page.getByText(/Tap the map to place the pin/)).toBeVisible({ timeout: 30_000 });
    expect(scripts.length).toBeGreaterThan(before);
  });
});

test.describe("a pin moved after a device fix", () => {
  test.use({
    permissions: ["geolocation"],
    geolocation: { longitude: 124.651234, latitude: 8.482345, accuracy: 9 },
  });

  test("stops being a device reading, and drops the accuracy with it", async ({
    page,
    request,
  }, testInfo) => {
    /*
      The combination, which is the one that can quietly lie. A reading is
      taken, then somebody nudges the pin to the house next door because the
      phone was standing in the road. What is stored is now a point the
      satellite never saw — and if the provenance still says "Device GPS" with
      "±9 m" beside it, the record claims a measurement of a place nobody
      measured. Both have to fall away together: the two fields describe the
      same act, so they cannot be allowed to describe different ones.
    */
    const ownerId = await createOwner(request, uniqueLabel(testInfo, "FixPin"));

    await viewAs(page, "administrator");
    await page.goto(`/owners/${ownerId}`);
    await page.getByRole("button", { name: "Use current location" }).click();
    await expect(page.getByText(/Fix obtained, accurate to about 9 m/)).toBeVisible();

    await page.getByRole("button", { name: "Place a pin on the map" }).click();
    await expect(page.getByText(/Pin placed at 124.651234/)).toBeVisible({ timeout: 30_000 });

    // Away from the centre, where the pin already is.
    await page
      .locator('[data-testid="location-picker-map"] canvas')
      .first()
      .click({ position: { x: 110, y: 70 } });
    await expect(page.getByText(/Pin placed at 124.651234/)).toHaveCount(0);

    await page.getByLabel(/household was asked and agreed/).check();
    await page.getByRole("button", { name: "Record location" }).click();

    await expect(page.getByText(/needs verifying/)).toBeVisible();
    await expect(page.getByText("Placed by hand")).toBeVisible();
    await expect(page.getByText("Device GPS")).toHaveCount(0);
    // The reading's accuracy does not survive onto a point it does not describe.
    await expect(page.getByText("±9 m")).toHaveCount(0);
    await expect(page.getByText("Unknown")).toBeVisible();
  });
});
