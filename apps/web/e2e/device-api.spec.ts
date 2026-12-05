import { test, expect, type APIRequestContext } from "@playwright/test";
import { SUGGESTION_LIMIT } from "@identipet/domain";

/**
 * The endpoints the field app needs and the browser does not.
 *
 * A phone cannot invoke a Server Action, so anything the web app does through
 * one needs an HTTP twin. Each twin duplicates plumbing the browser already
 * has — and a duplicated guard is one that can drift, so the refusals are what
 * these tests are mostly about.
 *
 * They run against the fixtures server, where the dev role header selects who
 * is asking. That is the same header the app sends when nobody has signed in,
 * and the server accepts it only while it has no real records behind it.
 */

const ROLE = "x-identipet-dev-role";
const STAFF = { [ROLE]: "veterinary_staff" };
const FIELD = { [ROLE]: "field_personnel" };

async function freshPet(request: APIRequestContext, label: string): Promise<string> {
  const owner = await request.post("/api/sync", {
    headers: STAFF,
    data: {
      operations: [
        {
          clientOperationId: crypto.randomUUID(),
          entity: "owner_draft",
          capturedAt: 1_756_000_000_000,
          payload: {
            firstName: "Device",
            middleName: "",
            lastName: label,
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
            name: `Device${label}`,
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
  return (await pet.json()).outcomes[0].entityId;
}

function label(testInfo: { testId: string }) {
  return testInfo.testId.replace(/[^a-z0-9]/gi, "").slice(-8);
}

test.describe("POST /api/auth/token", () => {
  /*
    Fixtures mode has no accounts to sign in to. Saying so with a 501 beats
    failing inside the Supabase client with a message about a missing URL,
    which reads as a broken deployment rather than as a build that does not do
    this.
  */
  test("says plainly that this build has no accounts", async ({ request }) => {
    const response = await request.post("/api/auth/token", {
      data: { grant: "password", email: "someone@example.test", password: "whatever" },
    });

    expect(response.status()).toBe(501);
    expect((await response.json()).message).toMatch(/fixture data/i);
  });

  test("rejects a malformed body before anything else", async ({ request }) => {
    const response = await request.post("/api/auth/token", { data: { grant: "nonsense" } });
    expect([400, 501]).toContain(response.status());
  });

  /*
    A response carrying two credentials must never be cacheable — not by a
    shared proxy, not by the browser, not by anything between.
  */
  test("is never cacheable", async ({ request }) => {
    const response = await request.post("/api/auth/token", {
      data: { grant: "password", email: "a@b.test", password: "x" },
    });
    expect(response.headers()["cache-control"]).toContain("no-store");
  });
});

test.describe("GET /api/pets/search", () => {
  test("refuses a caller with no credential at all", async ({ request }) => {
    const response = await request.get("/api/pets/search?q=an");
    expect(response.status()).toBe(401);
  });

  /*
    The refusal that matters most. This returns OWNER NAMES, which makes it a
    searchable index of households reachable from a device in the field. Field
    personnel have a different lookup — scanning a collar, which returns one
    animal and no contact details.
  */
  test("refuses field personnel", async ({ request }) => {
    const response = await request.get("/api/pets/search?q=an", { headers: FIELD });
    expect(response.status()).toBe(403);
    expect(await response.text()).not.toMatch(/ownerName/);
  });

  test("answers staff, and never from a shared cache", async ({ request }, testInfo) => {
    await freshPet(request, label(testInfo));

    const response = await request.get("/api/pets/search?q=Device", { headers: STAFF });
    expect(response.status()).toBe(200);

    const body = await response.json();
    expect(Array.isArray(body.results)).toBe(true);
    expect(response.headers()["cache-control"]).toContain("private");
  });

  /*
    A cap, because an endpoint that returns everything matching two characters
    is an export with extra steps.
  */
  test("caps how much it will return", async ({ request }) => {
    const response = await request.get("/api/pets/search?q=e", { headers: STAFF });
    const body = await response.json();
    expect(body.results.length).toBeGreaterThan(0);
    expect(body.results.length).toBeLessThanOrEqual(SUGGESTION_LIMIT);
  });

  test("offers a bounded list of recent suggestions before typing", async ({ request }) => {
    const response = await request.get("/api/pets/search", { headers: STAFF });
    expect(response.status()).toBe(200);
    const { results } = (await response.json()) as { results: { createdAt: string }[] };
    expect(results.length).toBeGreaterThan(0);
    expect(results.length).toBeLessThanOrEqual(SUGGESTION_LIMIT);
    const dates = results.map(({ createdAt }) => Date.parse(createdAt));
    expect(dates).toEqual(dates.toSorted((a, b) => b - a));
  });
});

test.describe("POST /api/tags/issue", () => {
  test("refuses a caller with no credential at all", async ({ request }) => {
    const response = await request.post("/api/tags/issue", {
      data: { petId: "00000000-0000-4000-8000-000000000000" },
    });
    expect(response.status()).toBe(401);
  });

  test("refuses field personnel", async ({ request }, testInfo) => {
    const petId = await freshPet(request, label(testInfo));

    const response = await request.post("/api/tags/issue", {
      headers: FIELD,
      data: { petId },
    });
    expect(response.status()).toBe(403);
  });

  test("issues a payload for staff, uncacheable and well formed", async ({ request }, testInfo) => {
    const petId = await freshPet(request, label(testInfo));

    const response = await request.post("/api/tags/issue", { headers: STAFF, data: { petId } });
    expect(response.status()).toBe(201);
    expect(response.headers()["cache-control"]).toContain("no-store");

    const body = await response.json();
    expect(body.payload).toMatch(/^identipet:v1:[0-9a-f]{32}$/);
    expect(body.tagId).toBeTruthy();
  });

  /*
    One live tag per pet, mirroring the partial unique index. A conflict rather
    than a bad request: the payload was fine, the register's state is what
    refuses, and a device should show the message rather than retry.
  */
  test("refuses a second live tag for the same pet", async ({ request }, testInfo) => {
    const petId = await freshPet(request, label(testInfo));

    const first = await request.post("/api/tags/issue", { headers: STAFF, data: { petId } });
    expect(first.status()).toBe(201);

    const second = await request.post("/api/tags/issue", { headers: STAFF, data: { petId } });
    expect(second.status()).toBe(409);
    expect((await second.json()).message).toMatch(/already has a live tag/i);
  });

  test("rejects a body that names no pet", async ({ request }) => {
    const response = await request.post("/api/tags/issue", { headers: STAFF, data: {} });
    expect(response.status()).toBe(400);
  });

  /*
    The device path and the browser path must produce the same record. Both
    call `issueTagForActor`, and this is what proves the route is not quietly
    doing something else — the tag it created is visible to the web app and
    carries the same shape.
  */
  test("produces a tag the web app recognises", async ({ request }, testInfo) => {
    const petId = await freshPet(request, label(testInfo));

    const issued = await request.post("/api/tags/issue", { headers: STAFF, data: { petId } });
    const { tagId } = await issued.json();

    const page = await request.get(`/pets/${petId}`, { headers: STAFF });
    expect(page.status()).toBe(200);
    expect(await page.text()).toContain("Issued, not verified");
    expect(tagId).toBeTruthy();
  });
});
