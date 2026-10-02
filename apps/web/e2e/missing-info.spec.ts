import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

/**
 * "No contact number", "No email": what a record still lacks, wherever it is
 * shown — the list row, the record page, and the device API the phone reads.
 *
 * Each test makes its own household with a known set of gaps, so the labels it
 * expects are exactly the ones it caused.
 */

const STAFF = { "x-identipet-dev-role": "veterinary_staff" };

async function viewAs(page: Page) {
  await page
    .context()
    .addCookies([{ name: "identipet_dev_role", value: "veterinary_staff", url: APP_ORIGIN }]);
}

function unique(testInfo: { testId: string }) {
  return `Gaps${testInfo.testId.replace(/[^a-z0-9]/gi, "").slice(-6)}`;
}

/** A household with a contact number and nothing else optional. */
async function sparseHousehold(request: APIRequestContext, lastName: string) {
  const owner = await request.post("/api/sync", {
    headers: STAFF,
    data: {
      operations: [
        {
          clientOperationId: crypto.randomUUID(),
          entity: "owner_draft",
          capturedAt: 1_756_000_000_000,
          payload: {
            firstName: "Sparse",
            middleName: "",
            lastName,
            contactNumber: "+63 917 555 0101",
            email: "",
            addressLine: "",
            barangayId: "",
          },
        },
      ],
    },
  });
  const ownerId = (await owner.json()).outcomes[0].entityId as string;

  const pet = await request.post("/api/sync", {
    headers: STAFF,
    data: {
      operations: [
        {
          clientOperationId: crypto.randomUUID(),
          entity: "pet_draft",
          capturedAt: 1_756_000_000_001,
          payload: {
            ownerId,
            name: lastName,
            species: "dog",
            breed: "Aspin",
            sex: "unknown",
            color: "",
            birthDate: "",
            distinguishingMarks: "",
          },
        },
      ],
    },
  });
  const petId = (await pet.json()).outcomes[0].entityId as string;
  return { ownerId, petId };
}

test("an owner's record and list row name exactly what is missing", async ({
  page,
  request,
}, testInfo) => {
  const last = unique(testInfo);
  const { ownerId } = await sparseHousehold(request, last);
  await viewAs(page);

  await page.goto(`/owners/${ownerId}`);
  const labels = page.getByTestId("missing-info");
  await expect(labels).toHaveText([
    "No email",
    "No street address",
    "No barangay",
    "No household location",
  ]);
  // It had a contact number, so it must not be accused of lacking one.
  await expect(page.getByText("No contact number")).toHaveCount(0);
  await page.screenshot({ path: `test-results/missing-info-owner-${testInfo.project.name}.png` });

  await page.goto(`/owners?q=${last}`);
  await expect(page.getByTestId("register-list").getByText("No email")).toBeVisible();
  await page.screenshot({ path: `test-results/missing-info-list-${testInfo.project.name}.png` });
});

test("an animal's record names its gaps", async ({ page, request }, testInfo) => {
  const { petId } = await sparseHousehold(request, unique(testInfo));
  await viewAs(page);

  await page.goto(`/pets/${petId}`);
  await expect(page.getByTestId("missing-info")).toHaveText([
    "No colour",
    "No birth date",
    "No distinguishing marks",
    "No photograph",
  ]);
  // Breed was given.
  await expect(page.getByText("No breed")).toHaveCount(0);
});

test("the phone receives the same gaps, without the contact details", async ({
  request,
}, testInfo) => {
  const last = unique(testInfo);
  const { ownerId, petId } = await sparseHousehold(request, last);

  const list = await (await request.get(`/api/owners/search?q=${last}`, { headers: STAFF })).json();
  const row = list.rows.find((r: { id: string }) => r.id === ownerId);
  expect(row.missing).toEqual([
    "No email",
    "No street address",
    "No barangay",
    "No household location",
  ]);
  // The list still carries no contact details — only which are absent.
  expect(JSON.stringify(row)).not.toContain("555 0101");

  const pet = await (await request.get(`/api/pets/${petId}`, { headers: STAFF })).json();
  expect(pet.missing).toEqual([
    "No colour",
    "No birth date",
    "No distinguishing marks",
    "No photograph",
  ]);
});

test("a complete household shows no gaps", async ({ page, request }, testInfo) => {
  const ownerOp = crypto.randomUUID();
  const created = await request.post("/api/sync", {
    headers: STAFF,
    data: {
      operations: [
        {
          clientOperationId: ownerOp,
          entity: "owner_draft",
          capturedAt: 1_756_000_000_000,
          payload: {
            firstName: "Complete",
            middleName: "",
            lastName: unique(testInfo),
            contactNumber: "+63 917 555 0101",
            email: "complete@example.test",
            addressLine: "12 Max Suniel Street",
            barangayId: "b1000000-0000-4000-8000-000000000001",
          },
        },
        {
          clientOperationId: crypto.randomUUID(),
          entity: "household_location",
          capturedAt: 1_756_000_000_001,
          ownerClientOperationId: ownerOp,
          payload: {
            longitude: 124.608134,
            latitude: 8.458243,
            accuracyM: 8,
            source: "device_gps",
            consentGiven: true,
          },
        },
      ],
    },
  });
  const outcomes = (await created.json()).outcomes;
  expect(outcomes.map((o: { status: string }) => o.status)).toEqual(["applied", "applied"]);

  await viewAs(page);
  await page.goto(`/owners/${outcomes[0].entityId}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Complete");
  await expect(page.getByTestId("missing-info")).toHaveCount(0);
});
