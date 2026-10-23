import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

/**
 * Soft archive and restore.
 *
 * Archive, never delete. Audit entries, scan history, vaccination records and
 * tag history all reference these rows; removing one leaves a trail pointing at
 * nothing.
 *
 * Every test builds its own owner and pet so archiving cannot disturb the
 * seeded records other specs assert against.
 */

const ADMIN_HEADER = { "x-identipet-dev-role": "administrator" };

async function viewAs(page: Page, role: "administrator" | "veterinary_staff" | "field_personnel") {
  await page.context().addCookies([{ name: "identipet_dev_role", value: role, url: APP_ORIGIN }]);
}

function unique(testInfo: { testId: string }, prefix: string) {
  return `${prefix}${testInfo.testId.replace(/[^a-zA-Z0-9]/g, "").slice(-5)}${Math.random()
    .toString(36)
    .slice(2, 7)}`;
}

async function createOwner(request: APIRequestContext, lastName: string): Promise<string> {
  const res = await request.post("/api/sync", {
    headers: ADMIN_HEADER,
    data: {
      operations: [
        {
          clientOperationId: crypto.randomUUID(),
          entity: "owner_draft",
          capturedAt: 1_756_000_000_000,
          payload: {
            firstName: "Arch",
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
  return (await res.json()).outcomes[0].entityId;
}

async function createPet(
  request: APIRequestContext,
  ownerId: string,
  name: string,
): Promise<string> {
  const res = await request.post("/api/sync", {
    headers: ADMIN_HEADER,
    data: {
      operations: [
        {
          clientOperationId: crypto.randomUUID(),
          entity: "pet_draft",
          capturedAt: 1_756_000_000_001,
          payload: {
            ownerId,
            name,
            species: "dog",
            breed: "",
            sex: "unknown",
            color: "",
            birthDate: "",
            distinguishingMarks: "",
          },
        },
      ],
    },
  });
  return (await res.json()).outcomes[0].entityId;
}

/*
  A Server Action round trip, not a render.

  Archiving runs the action, mutates the store, writes an audit entry and
  revalidates two paths before this text can appear. Alone that is well under a
  second; under the full suite — 456 tests in parallel against a production
  build, with a dev server alongside for the hydration project — it
  occasionally passes 5s and the default assertion timeout expires.

  Nothing is wrong with the behaviour, only with how long the test is prepared
  to wait, so the wait is what changes. A blanket increase would hide genuine
  slowness elsewhere; this is scoped to the assertions that follow a write.
*/
async function archive(page: Page, kind: "owner" | "pet", reason: string) {
  await page.getByRole("button", { name: `Archive this ${kind}` }).click();
  await page.getByLabel("Reason").fill(reason);
  await page.getByRole("button", { name: "Archive", exact: true }).click();
}

test.describe("permission", () => {
  test("field personnel cannot archive", async ({ page, request }, testInfo) => {
    const ownerId = await createOwner(request, unique(testInfo, "Perm"));
    await viewAs(page, "field_personnel");
    await page.goto(`/owners/${ownerId}`);

    await expect(page.getByRole("button", { name: "Archive this owner" })).toHaveCount(0);
  });
});

test.describe("referential integrity", () => {
  test("a household with live animals cannot be archived", async ({ page, request }, testInfo) => {
    const label = unique(testInfo, "Integrity");
    const ownerId = await createOwner(request, label);
    await createPet(request, ownerId, `${label}Pet`);

    await viewAs(page, "administrator");
    await page.goto(`/owners/${ownerId}`);
    await archive(page, "owner", "Household moved out of the pilot area.");

    // Otherwise the animal stays findable by scan while its owner record has
    // vanished from every list.
    await expect(page.getByText(/still has 1 registered animal/)).toBeVisible();
    await expect(page.getByText("This record is archived")).toHaveCount(0);
  });

  test("archiving the animal first then the household works", async ({
    page,
    request,
  }, testInfo) => {
    const label = unique(testInfo, "Order");
    const ownerId = await createOwner(request, label);
    const petId = await createPet(request, ownerId, `${label}Pet`);

    await viewAs(page, "administrator");

    await page.goto(`/pets/${petId}`);
    await archive(page, "pet", "Animal deceased, reported by the household.");
    await expect(page.getByText("This record is archived")).toBeVisible({ timeout: 15_000 });

    await page.goto(`/owners/${ownerId}`);
    await archive(page, "owner", "Household moved out of the pilot area.");
    await expect(page.getByText("This record is archived")).toBeVisible({ timeout: 15_000 });
  });

  test("an animal cannot be restored into an archived household", async ({
    page,
    request,
  }, testInfo) => {
    const label = unique(testInfo, "Restore");
    const ownerId = await createOwner(request, label);
    const petId = await createPet(request, ownerId, `${label}Pet`);

    await viewAs(page, "administrator");
    await page.goto(`/pets/${petId}`);
    await archive(page, "pet", "Animal deceased, reported by the household.");
    await page.goto(`/owners/${ownerId}`);
    await archive(page, "owner", "Household moved out of the pilot area.");

    await page.goto(`/pets/${petId}`);
    await page.getByRole("button", { name: "Restore" }).click();

    // Restoring here would recreate exactly the orphan the archive guard exists
    // to prevent.
    await expect(page.getByText(/household is archived/)).toBeVisible();
  });
});

test.describe("archived records are retained, not deleted", () => {
  test("the record is still reachable and says it is archived", async ({
    page,
    request,
  }, testInfo) => {
    const label = unique(testInfo, "Retain");
    const ownerId = await createOwner(request, label);
    const reason = "Duplicate of an existing household record.";

    await viewAs(page, "administrator");
    await page.goto(`/owners/${ownerId}`);
    await archive(page, "owner", reason);

    await expect(page.getByText("This record is archived")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(reason)).toBeVisible();

    // A 404 here would make the record unrestorable — reachable by direct URL
    // is the whole point of archiving rather than deleting.
    const response = await page.goto(`/owners/${ownerId}`);
    expect(response?.status()).toBe(200);
  });

  test("it disappears from search but can be restored", async ({ page, request }, testInfo) => {
    const label = unique(testInfo, "Search");
    const ownerId = await createOwner(request, label);

    await viewAs(page, "administrator");
    await page.goto(`/owners?q=${label}`);
    await expect(page.getByText(`Arch ${label}`)).toBeVisible();

    await page.goto(`/owners/${ownerId}`);
    await archive(page, "owner", "Registered in error during a training session.");
    await expect(page.getByText("This record is archived")).toBeVisible({ timeout: 15_000 });

    await page.goto(`/owners?q=${label}`);
    await expect(page.getByText("No matches")).toBeVisible();

    await page.goto(`/owners/${ownerId}`);
    await page.getByRole("button", { name: "Restore" }).click();
    await expect(page.getByText(/appears in searches again/)).toBeVisible();

    await page.goto(`/owners?q=${label}`);
    await expect(page.getByText(`Arch ${label}`)).toBeVisible();
  });
});

test.describe("archiving an animal deactivates its tag", () => {
  test("a live tag stops resolving", async ({ page, request }, testInfo) => {
    const label = unique(testInfo, "Tag");
    const ownerId = await createOwner(request, label);
    const petId = await createPet(request, ownerId, `${label}Pet`);

    await viewAs(page, "administrator");

    /*
      Issued through the device route: the pet record no longer creates codes
      (collars come from Tag Storage), and this test needs a live tag with a
      payload it can scan, not the storage flow.
    */
    const issued = await page.request.post("/api/tags/issue", { data: { petId } });
    expect(issued.status(), await issued.text()).toBe(201);
    const payload = ((await issued.json()) as { payload: string }).payload;

    await page.goto(`/pets/${petId}`);
    await page.getByLabel("Scanned tag code").fill(payload);
    await page.getByRole("button", { name: "Confirm tag" }).click();
    await expect(page.getByText("Tag verified and active.")).toBeVisible();

    expect(
      (await (await page.request.post("/api/scan/resolve", { data: { payload } })).json()).result,
    ).toBe("known");

    await archive(page, "pet", "Animal rehomed outside the pilot area.");
    await expect(page.getByText(/collar tag deactivated/)).toBeVisible();

    // A live tag on an archived animal would open a record nobody can find.
    expect(
      (await (await page.request.post("/api/scan/resolve", { data: { payload } })).json()).result,
    ).toBe("inactive");
  });
});

/**
 * The Archive page: everything put away, with Restore, in one place.
 */
test.describe("the archive page", () => {
  test("lists an archived household with its reason, and restores it", async ({
    page,
    request,
  }, testInfo) => {
    const label = unique(testInfo, "Bin");
    const ownerId = await createOwner(request, label);

    await viewAs(page, "administrator");
    await page.goto(`/owners/${ownerId}`);
    await archive(page, "owner", "Registered twice by mistake.");
    await expect(page.getByText("This record is archived")).toBeVisible({ timeout: 15_000 });

    // By URL: on a phone the link sits in the "More" menu, not the bottom bar.
    await page.goto("/archive");
    const row = page.getByTestId("archived-owner").filter({ hasText: `Arch ${label}` });
    await expect(row).toContainText("Registered twice by mistake.");
    await row.getByRole("button", { name: `Restore Arch ${label}` }).click();
    await expect(
      page.getByTestId("archived-owner").filter({ hasText: `Arch ${label}` }),
    ).toHaveCount(0, { timeout: 15_000 });

    await page.goto(`/owners?q=${label}`);
    await expect(page.getByText(`Arch ${label}`)).toBeVisible();
  });

  test("an animal waits for its household to be restored first", async ({
    page,
    request,
  }, testInfo) => {
    const label = unique(testInfo, "BinPet");
    const ownerId = await createOwner(request, label);
    const petId = await createPet(request, ownerId, `${label}Pet`);

    await viewAs(page, "administrator");
    await page.goto(`/pets/${petId}`);
    await archive(page, "pet", "Animal deceased, reported by the household.");
    await expect(page.getByText("This record is archived")).toBeVisible({ timeout: 15_000 });
    await page.goto(`/owners/${ownerId}`);
    await archive(page, "owner", "Household moved out of the pilot area.");
    await expect(page.getByText("This record is archived")).toBeVisible({ timeout: 15_000 });

    await page.goto("/archive");
    const petRow = page.getByTestId("archived-pet").filter({ hasText: `${label}Pet` });
    await expect(petRow).toContainText("Household archived");

    // Restoring it now would recreate the orphan the archive guard prevents.
    await petRow.getByRole("button", { name: `Restore ${label}Pet` }).click();
    await expect(petRow.getByText(/Restore the household first/)).toBeVisible();

    const ownerRow = page.getByTestId("archived-owner").filter({ hasText: `Arch ${label}` });
    await ownerRow.getByRole("button", { name: `Restore Arch ${label}` }).click();
    await expect(ownerRow).toHaveCount(0, { timeout: 15_000 });

    await page
      .getByTestId("archived-pet")
      .filter({ hasText: `${label}Pet` })
      .getByRole("button", { name: `Restore ${label}Pet` })
      .click();
    await expect(page.getByTestId("archived-pet").filter({ hasText: `${label}Pet` })).toHaveCount(
      0,
      { timeout: 15_000 },
    );
  });

  test("field personnel have no archive", async ({ page }) => {
    await viewAs(page, "field_personnel");
    await page.goto("/archive");

    await expect(page.getByRole("link", { name: "Archive", exact: true })).toHaveCount(0);
    await expect(page.getByTestId("archived-owner")).toHaveCount(0);
    await expect(page.getByTestId("archived-pet")).toHaveCount(0);
  });
});

test.describe("archiving is audited", () => {
  test("with its reason", async ({ page, request }, testInfo) => {
    const label = unique(testInfo, "Audit");
    const ownerId = await createOwner(request, label);
    const reason = "Household withdrew consent for registration.";

    await viewAs(page, "administrator");
    await page.goto(`/owners/${ownerId}`);
    await archive(page, "owner", reason);
    await expect(page.getByText("This record is archived")).toBeVisible({ timeout: 15_000 });

    await page.goto("/audit");
    const entry = page
      .getByTestId("audit-entry")
      .filter({ hasText: "Owner archived" })
      .filter({ hasText: reason })
      .first();
    await expect(entry).toBeVisible();
  });
});
