import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

/**
 * "Show on the map", from a record to the household's position.
 *
 * The shortest route from "whose dog is this" to "where do I return it". A pet
 * record is usually what somebody opens when a stray is brought in, and an
 * animal has no address of its own — it lives where its household does, which
 * is why the button on a pet points at its OWNER.
 *
 * ## The privacy design, which is most of the point
 *
 * The link carries the OWNER ID, never the coordinates. A `?lat=&lng=` link
 * would put a household's doorstep into browser history, into any proxy log
 * along the way, and into the `Referer` of whatever loads next — and the
 * exact-location gate exists precisely so those numbers only reach somebody
 * entitled to them. The map resolves the point server-side through the same
 * entitlement-checked read the owner record uses, so a link forwarded to a
 * colleague without the capability opens a refusal rather than a map of
 * somebody's house.
 */

const ROLE_HEADER = "x-identipet-dev-role";
const ADMIN = { [ROLE_HEADER]: "administrator" };

// Carmela Aquino, seeded with a household location.
const OWNER_WITH_LOCATION = "c0000000-0000-4000-8000-000000000001";

async function viewAs(page: Page, role: "administrator" | "veterinary_staff" | "field_personnel") {
  await page.context().addCookies([{ name: "identipet_dev_role", value: role, url: APP_ORIGIN }]);
}

async function ownerWithoutLocation(request: APIRequestContext, lastName: string): Promise<string> {
  const created = await request.post("/api/sync", {
    headers: ADMIN,
    data: {
      operations: [
        {
          clientOperationId: crypto.randomUUID(),
          entity: "owner_draft",
          capturedAt: 1_756_000_000_000,
          payload: {
            firstName: "Unlocated",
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

test.describe("the button on a household", () => {
  test("links to the map by owner id, and carries no coordinates", async ({ page }) => {
    /*
      The assertion that matters more than the feature. Two seeded coordinates
      are checked for by value: if either ever appears in the href, the link is
      leaking a doorstep into every place a URL goes.
    */
    await viewAs(page, "administrator");
    await page.goto(`/owners/${OWNER_WITH_LOCATION}`);

    const button = page.getByRole("link", { name: "Show on the map" });
    await expect(button).toBeVisible();

    const href = await button.getAttribute("href");
    expect(href).toBe(`/map?owner=${OWNER_WITH_LOCATION}`);
    expect(href).not.toContain("124.");
    expect(href).not.toContain("8.4");
    expect(href).not.toMatch(/lat|lng|longitude|latitude/i);
  });

  test("is not offered when nobody has located the household", async ({ page, request }) => {
    // Sending somebody to the whole city plus a sentence explaining why is a
    // worse answer than not offering the control.
    const ownerId = await ownerWithoutLocation(request, `Nowhere${Date.now()}`);

    await viewAs(page, "administrator");
    await page.goto(`/owners/${ownerId}`);

    await expect(page.getByRole("link", { name: "Show on the map" })).toHaveCount(0);
  });

  test("is not offered to somebody the map would refuse", async ({ page }) => {
    /*
      Field personnel hold no `view_exact_location` by default, and the map page
      requires it. Offering a control that is going to say no is worse than not
      offering it — and this is the case that needs stating, because such a
      person CAN see this household's coordinates on this screen after a valid
      scan. Seeing a point and being allowed to open the map are separate
      entitlements.
    */
    await viewAs(page, "field_personnel");
    await page.goto(`/owners/${OWNER_WITH_LOCATION}`);

    await expect(page.getByRole("link", { name: "Show on the map" })).toHaveCount(0);
  });
});

test.describe("the button on an animal", () => {
  test("points at the household, because an animal has no address", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/pets");
    await page
      .getByRole("link", { name: /Bantay/ })
      .first()
      .click();

    const button = page.getByRole("link", { name: "Show on the map" });
    await expect(button).toBeVisible();
    await expect(button).toHaveAttribute("href", `/map?owner=${OWNER_WITH_LOCATION}`);
  });
});

test.describe("the map, opened on one household", () => {
  test("says whose it is and links back to the record", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto(`/map?owner=${OWNER_WITH_LOCATION}`);

    await expect(page.getByText(/Centred on/)).toBeVisible();
    await expect(
      page
        .getByRole("link", { name: /Aquino/ })
        .and(page.locator(`[href="/owners/${OWNER_WITH_LOCATION}"]`)),
    ).toBeVisible();
  });

  test("still draws the map when the household cannot be shown", async ({ page, request }) => {
    /*
      One sentence for every reason — an owner that does not exist, one that is
      archived, one with no point, one this viewer may not see. Telling them
      apart would let somebody probe which households have been surveyed by
      watching where the map lands, which is itself information they should not
      have.
    */
    const ownerId = await ownerWithoutLocation(request, `Unshowable${Date.now()}`);

    await viewAs(page, "administrator");
    await page.goto(`/map?owner=${ownerId}`);

    await expect(page.getByText(/no location you can be shown/)).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: /map/i })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Barangay", exact: true })).toBeVisible();
  });

  test("gives the same answer for an owner that does not exist", async ({ page }) => {
    // Same sentence, so a probe learns nothing from the difference.
    await viewAs(page, "administrator");
    await page.goto("/map?owner=c0000000-0000-4000-8000-0000000000ff");

    await expect(page.getByText(/no location you can be shown/)).toBeVisible();
  });

  test("refuses the whole page to somebody without the capability", async ({ page }) => {
    // The link is not the gate; this is. A forwarded URL opens a refusal.
    await viewAs(page, "field_personnel");
    await page.goto(`/map?owner=${OWNER_WITH_LOCATION}`);

    await expect(page.getByText(/do not have/i)).toBeVisible();
    await expect(page.getByText(/Centred on/)).toHaveCount(0);
  });
});
