import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

/**
 * The vaccination due list, and the duplicate-household check the phone asks.
 *
 * The due list is only worth having if it agrees with the badges — an animal on
 * the overdue list wearing a green "Up to date" badge would discredit both. The
 * case that matters most is the booster: recording one leaves the earlier dose
 * on file with its old due date, and the list must stop naming the animal the
 * moment the booster is recorded.
 *
 * Dates are relative to today, so these tests do not quietly expire.
 */

const ROLE = "x-identipet-dev-role";
const STAFF = { [ROLE]: "veterinary_staff" };
const FIELD = { [ROLE]: "field_personnel" };

/** A calendar date this many days from today, YYYY-MM-DD. */
function day(offset: number): string {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
}

function label(testInfo: { testId: string }) {
  return testInfo.testId.replace(/[^a-z0-9]/gi, "").slice(-8);
}

async function viewAs(page: Page, role: "veterinary_staff" | "field_personnel") {
  await page.context().addCookies([{ name: "identipet_dev_role", value: role, url: APP_ORIGIN }]);
}

async function freshPet(
  request: APIRequestContext,
  tag: string,
): Promise<{ petId: string; ownerId: string; petName: string; lastName: string }> {
  const lastName = `Due${tag}`;
  const owner = await request.post("/api/sync", {
    headers: STAFF,
    data: {
      operations: [
        {
          clientOperationId: crypto.randomUUID(),
          entity: "owner_draft",
          capturedAt: 1_756_000_000_000,
          payload: {
            firstName: "Round",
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
  const ownerId = (await owner.json()).outcomes[0].entityId;

  const petName = `Due${tag}`;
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
            name: petName,
            species: "dog",
            breed: "",
            sex: "male",
            color: "",
            birthDate: "",
            distinguishingMarks: "",
          },
        },
      ],
    },
  });
  return { petId: (await pet.json()).outcomes[0].entityId, ownerId, petName, lastName };
}

async function vaccinate(
  request: APIRequestContext,
  petId: string,
  given: string,
  due: string,
): Promise<void> {
  const response = await request.post(`/api/pets/${petId}/vaccinations`, {
    headers: STAFF,
    data: {
      vaccineName: "Anti-Rabies",
      dateAdministered: given,
      nextDueDate: due,
      dose: "",
      manufacturer: "",
      batchLot: "",
      administeredBy: "",
      facility: "",
      notes: "",
    },
  });
  expect(response.status()).toBe(201);
}

async function dueRows(request: APIRequestContext) {
  const response = await request.get("/api/vaccinations/due", { headers: STAFF });
  expect(response.status()).toBe(200);
  return (await response.json()) as {
    rows: { petId: string; standing: string; nextDueDate: string }[];
    overdue: number;
    dueSoon: number;
  };
}

test.describe("GET /api/vaccinations/due", () => {
  test("refuses a caller with no credential", async ({ request }) => {
    const response = await request.get("/api/vaccinations/due");
    expect(response.status()).toBe(401);
  });

  // Field personnel walk the rounds, so the list is theirs too.
  test("answers field personnel", async ({ request }) => {
    const response = await request.get("/api/vaccinations/due", { headers: FIELD });
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toContain("private");
  });

  test("names an overdue animal, and drops it once the booster is recorded", async ({
    request,
  }, testInfo) => {
    const { petId } = await freshPet(request, label(testInfo));
    await vaccinate(request, petId, day(-400), day(-35));

    const before = await dueRows(request);
    const row = before.rows.find((r) => r.petId === petId);
    expect(row?.standing).toBe("overdue");
    expect(row?.nextDueDate).toBe(day(-35));

    await vaccinate(request, petId, day(-2), day(363));

    const after = await dueRows(request);
    expect(after.rows.some((r) => r.petId === petId)).toBe(false);

    // And the badge agrees with the list.
    const detail = await (await request.get(`/api/pets/${petId}`, { headers: STAFF })).json();
    expect(detail.vaccination).toBe("current");
  });

  test("lists an animal due within 30 days as due soon", async ({ request }, testInfo) => {
    const { petId } = await freshPet(request, label(testInfo));
    await vaccinate(request, petId, day(-350), day(10));

    const row = (await dueRows(request)).rows.find((r) => r.petId === petId);
    expect(row?.standing).toBe("due_soon");
  });

  test("puts overdue animals before due-soon ones", async ({ request }) => {
    const { rows } = await dueRows(request);
    const firstSoon = rows.findIndex((r) => r.standing === "due_soon");
    const lastOverdue = rows.map((r) => r.standing).lastIndexOf("overdue");
    if (firstSoon !== -1 && lastOverdue !== -1) expect(lastOverdue).toBeLessThan(firstSoon);
  });
});

test.describe("the /due page", () => {
  test("shows an overdue animal and opens its record", async ({ page, request }, testInfo) => {
    const { petId, petName } = await freshPet(request, label(testInfo));
    await vaccinate(request, petId, day(-400), day(-35));

    await viewAs(page, "field_personnel");
    await page.goto("/due");

    await expect(page.getByRole("heading", { name: "Vaccinations due" })).toBeVisible();
    const link = page.getByTestId("due-list").getByRole("link", { name: new RegExp(petName) });
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === `/pets/${petId}` &&
        /^\/due\??$/.test(url.searchParams.get("returnTo") ?? ""),
    );
  });
});

test.describe("GET /api/owners/similar", () => {
  test("refuses a caller with no credential", async ({ request }) => {
    const response = await request.get("/api/owners/similar?first=Round&last=Robin");
    expect(response.status()).toBe(401);
  });

  test("needs both names", async ({ request }) => {
    const response = await request.get("/api/owners/similar?first=Round", { headers: FIELD });
    expect(response.status()).toBe(400);
  });

  test("finds a household being registered twice, without contact details", async ({
    request,
  }, testInfo) => {
    const { ownerId, lastName } = await freshPet(request, label(testInfo));

    const response = await request.get(
      `/api/owners/similar?first=Round&last=${encodeURIComponent(lastName)}`,
      { headers: FIELD },
    );
    expect(response.status()).toBe(200);

    const body = await response.json();
    const match = body.rows.find((r: { id: string }) => r.id === ownerId);
    expect(match).toBeTruthy();
    expect(match.exact).toBe(true);
    expect(JSON.stringify(body)).not.toMatch(/contactNumber|email/);
  });
});
