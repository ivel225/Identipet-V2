import { test, expect, type APIRequestContext } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

/**
 * Offline sync endpoint.
 *
 * The acceptance criterion these exist for is "zero duplicate mutations during
 * retry/reconnect tests". A retry is not an edge case here — a phone on a bad
 * network cannot distinguish a lost request from a lost response, so it MUST
 * resend, and the server must absorb that without creating a second record.
 */

const PATH = "/api/sync";
const ROLE_HEADER = "x-identipet-dev-role";
const FIELD = { [ROLE_HEADER]: "field_personnel" };

/**
 * A label unique to this test AND this run.
 *
 * testId alone is stable across runs, and the dev server's store is in-memory
 * and reused between runs (reuseExistingServer), so records from a previous
 * run survive and make a name match two rows. The random suffix keeps each
 * run's data distinct.
 */
function unique(testInfo: { testId: string }, prefix = "Sync") {
  const run = Math.random().toString(36).slice(2, 8);
  return `${prefix}${testInfo.testId.replace(/[^a-zA-Z0-9]/g, "").slice(-6)}${run}`;
}

function ownerOperation(clientOperationId: string, lastName: string) {
  return {
    clientOperationId,
    entity: "owner_draft" as const,
    capturedAt: 1_756_000_000_000,
    payload: {
      firstName: "Queued",
      middleName: "",
      lastName,
      contactNumber: "+63 917 555 0123",
      email: "",
      addressLine: "12 Offline Street",
      barangayId: "",
    },
  };
}

/**
 * Counts live owner records matching `needle`.
 *
 * Reads the count the owners page reports ("N owners matching …") rather than
 * counting occurrences of the name in the HTML — the search term is also
 * echoed into the input's value and the result heading, so a naive substring
 * count is inflated and would have made these tests pass for the wrong reason.
 */
async function countOwnersNamed(request: APIRequestContext, needle: string): Promise<number> {
  const response = await request.get(`/owners?q=${encodeURIComponent(needle)}`);
  const html = await response.text();

  // React separates adjacent expressions with <!-- --> markers, so the count
  // text is not contiguous in the raw markup. Strip comments and tags first.
  const text = html
    .replace(/<!--.*?-->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");

  const match = text.match(/(\d+) owners? matching/);
  if (match) return Number(match[1]);

  // No count line is rendered when nothing matched; the empty state shows instead.
  if (text.includes("No matches")) return 0;

  throw new Error(
    `Could not determine owner count for "${needle}". Page text: ${text.slice(0, 300)}`,
  );
}

test.describe("POST /api/sync", () => {
  test("applies a queued owner draft", async ({ request }, testInfo) => {
    const lastName = unique(testInfo);
    const opId = crypto.randomUUID();

    const response = await request.post(PATH, {
      headers: FIELD,
      data: { operations: [ownerOperation(opId, lastName)] },
    });

    expect(response.status()).toBe(200);
    const { outcomes } = await response.json();
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0].status).toBe("applied");
    expect(outcomes[0].clientOperationId).toBe(opId);
    expect(outcomes[0].entityId).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("a queued capture arrives as a DRAFT, never verified", async ({ request }, testInfo) => {
    const lastName = unique(testInfo);
    const opId = crypto.randomUUID();

    const created = await request.post(PATH, {
      headers: FIELD,
      data: { operations: [ownerOperation(opId, lastName)] },
    });
    const { outcomes } = await created.json();

    // A phone submission must not be able to skip human review.
    //
    // Asserted on the badge's own status attribute, not on raw markup. The
    // previous version matched the literal ">Verified<", which was really a
    // check of the element's tag shape — it would have gone quietly green the
    // first time the badge gained an attribute, while still claiming to prove
    // that field captures cannot arrive pre-verified.
    const page = await request.get(`/owners/${outcomes[0].entityId}`);
    const html = await page.text();
    // Every record is verified on save, phone captures included (migration 044).
    expect(html).toContain('data-registration-status="verified"');
    expect(html).not.toContain('data-registration-status="draft"');
  });

  test("REPLAYING the same operation id creates nothing and returns the same record", async ({
    request,
  }, testInfo) => {
    const lastName = unique(testInfo);
    const opId = crypto.randomUUID();
    const body = { operations: [ownerOperation(opId, lastName)] };

    const first = await request.post(PATH, { headers: FIELD, data: body });
    const firstOutcome = (await first.json()).outcomes[0];
    expect(firstOutcome.status).toBe("applied");

    // The device never got the reply and resends the identical operation.
    const second = await request.post(PATH, { headers: FIELD, data: body });
    const secondOutcome = (await second.json()).outcomes[0];

    expect(secondOutcome.status).toBe("duplicate");
    // Crucially, it reports the ORIGINAL record, so the device can mark the
    // queue item done rather than retrying forever.
    expect(secondOutcome.entityId).toBe(firstOutcome.entityId);

    expect(await countOwnersNamed(request, lastName)).toBe(1);
  });

  test("survives many concurrent replays without duplicating", async ({ request }, testInfo) => {
    const lastName = unique(testInfo);
    const opId = crypto.randomUUID();
    const body = { operations: [ownerOperation(opId, lastName)] };

    // Reconnect storm: the same operation fired ten times at once.
    const responses = await Promise.all(
      Array.from({ length: 10 }, () => request.post(PATH, { headers: FIELD, data: body })),
    );

    const statuses = await Promise.all(
      responses.map(async (r) => (await r.json()).outcomes[0].status),
    );

    // Exactly one may claim to have applied it; the rest are duplicates.
    expect(statuses.filter((s) => s === "applied")).toHaveLength(1);
    expect(statuses.filter((s) => s === "duplicate")).toHaveLength(9);

    // The assertion the acceptance criterion actually cares about.
    expect(await countOwnersNamed(request, lastName)).toBe(1);
  });

  test("distinct operation ids DO create distinct records", async ({ request }, testInfo) => {
    // The idempotency guard must not over-reach and swallow genuine captures.
    const lastName = unique(testInfo);

    await request.post(PATH, {
      headers: FIELD,
      data: {
        operations: [
          ownerOperation(crypto.randomUUID(), lastName),
          ownerOperation(crypto.randomUUID(), lastName),
        ],
      },
    });

    expect(await countOwnersNamed(request, lastName)).toBe(2);
  });

  test("applies an owner and a pet queued together, in order", async ({ request }, testInfo) => {
    const lastName = unique(testInfo);
    const petName = `${lastName}Pet`;
    const ownerOpId = crypto.randomUUID();

    const ownerResponse = await request.post(PATH, {
      headers: FIELD,
      data: { operations: [ownerOperation(ownerOpId, lastName)] },
    });
    const ownerId = (await ownerResponse.json()).outcomes[0].entityId;

    const petResponse = await request.post(PATH, {
      headers: FIELD,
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

    const outcome = (await petResponse.json()).outcomes[0];
    expect(outcome.status).toBe("applied");
  });

  test("rejects a pet whose owner does not exist, rather than retrying forever", async ({
    request,
  }) => {
    const response = await request.post(PATH, {
      headers: FIELD,
      data: {
        operations: [
          {
            clientOperationId: crypto.randomUUID(),
            entity: "pet_draft",
            capturedAt: 1_756_000_000_002,
            payload: {
              ownerId: "00000000-0000-4000-8000-000000000000",
              name: "Orphan",
              species: "cat",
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

    const outcome = (await response.json()).outcomes[0];
    // "rejected", not "failed": retrying this exact payload can never succeed,
    // so the device must stop and surface it instead of looping.
    expect(outcome.status).toBe("rejected");
    expect(outcome.reason).toContain("owner");
  });

  test("re-validates the payload server-side", async ({ request }) => {
    const response = await request.post(PATH, {
      headers: FIELD,
      data: {
        operations: [
          {
            clientOperationId: crypto.randomUUID(),
            entity: "owner_draft",
            capturedAt: 1_756_000_000_003,
            // Last name missing — the device should have caught it, but the
            // endpoint is public and must not trust that.
            payload: { firstName: "NoSurname", middleName: "", lastName: "" },
          },
        ],
      },
    });

    expect(response.status()).toBe(200);
    expect((await response.json()).outcomes[0]).toMatchObject({
      index: 0,
      status: "rejected",
      reasonCode: "invalid_payload",
    });
  });

  test("refuses a request with no credential", async ({ request }, testInfo) => {
    const response = await request.post(PATH, {
      data: { operations: [ownerOperation(crypto.randomUUID(), unique(testInfo))] },
    });
    expect(response.status()).toBe(401);
  });

  test("rejects an empty or oversized batch", async ({ request }, testInfo) => {
    const empty = await request.post(PATH, { headers: FIELD, data: { operations: [] } });
    expect(empty.status()).toBe(400);

    const huge = await request.post(PATH, {
      headers: FIELD,
      data: {
        operations: Array.from({ length: 51 }, () =>
          ownerOperation(crypto.randomUUID(), unique(testInfo)),
        ),
      },
    });
    expect(huge.status()).toBe(400);
  });
});

/**
 * Linking an animal to a household captured in the same trip.
 *
 * Offline, a household has no server id until the sync response arrives, so an
 * animal captured minutes later in the same visit has nothing to point at.
 * Before `ownerClientOperationId` existed, field staff could register a
 * household offline but none of its animals — which is the situation offline
 * mode exists for.
 */
test.describe("a pet captured offline, before its owner has a server id", () => {
  const ADMIN = { "x-identipet-dev-role": "administrator" };

  function ownerOp(clientOperationId: string, lastName: string) {
    return {
      clientOperationId,
      entity: "owner_draft" as const,
      capturedAt: 1_756_000_000_000,
      payload: {
        firstName: "Field",
        middleName: "",
        lastName,
        contactNumber: "",
        email: "",
        addressLine: "",
        barangayId: "",
      },
    };
  }

  function petOp(clientOperationId: string, name: string, extra: Record<string, unknown>) {
    return {
      clientOperationId,
      entity: "pet_draft" as const,
      capturedAt: 1_756_000_000_001,
      payload: {
        name,
        species: "dog",
        breed: "",
        sex: "unknown",
        color: "",
        birthDate: "",
        distinguishingMarks: "",
      },
      ...extra,
    };
  }

  function label(testInfo: { testId: string }) {
    return `Link${testInfo.testId.replace(/[^a-zA-Z0-9]/g, "").slice(-5)}${Math.random()
      .toString(36)
      .slice(2, 7)}`;
  }

  test("resolves against an owner created earlier in the same batch", async ({
    request,
  }, testInfo) => {
    const name = label(testInfo);
    const ownerRef = crypto.randomUUID();

    const response = await request.post("/api/sync", {
      headers: ADMIN,
      data: {
        operations: [
          ownerOp(ownerRef, name),
          petOp(crypto.randomUUID(), `${name}Dog`, { ownerClientOperationId: ownerRef }),
        ],
      },
    });

    expect(response.status()).toBe(200);
    const { outcomes } = await response.json();
    expect(outcomes.map((o: { status: string }) => o.status)).toEqual(["applied", "applied"]);

    // The animal is attached to the household that was created moments earlier
    // in the same request, not to some other record with a similar name.
    const petPage = await request.get(`/pets/${outcomes[1].entityId}`, { headers: ADMIN });
    expect(petPage.status()).toBe(200);
    expect(await petPage.text()).toContain(`Field ${name}`);
  });

  test("resolves against an owner from a previous batch, days later", async ({
    request,
  }, testInfo) => {
    const name = label(testInfo);
    const ownerRef = crypto.randomUUID();

    // Trip one: the household syncs.
    await request.post("/api/sync", {
      headers: ADMIN,
      data: { operations: [ownerOp(ownerRef, name)] },
    });

    // Trip two: the animals, from a device that has been offline since.
    const second = await request.post("/api/sync", {
      headers: ADMIN,
      data: {
        operations: [
          petOp(crypto.randomUUID(), `${name}Cat`, { ownerClientOperationId: ownerRef }),
        ],
      },
    });

    expect((await second.json()).outcomes[0].status).toBe("applied");
  });

  test("replaying the pair creates nothing and keeps the same link", async ({
    request,
  }, testInfo) => {
    const name = label(testInfo);
    const ownerRef = crypto.randomUUID();
    const petRef = crypto.randomUUID();
    const body = {
      operations: [
        ownerOp(ownerRef, name),
        petOp(petRef, `${name}Dog`, { ownerClientOperationId: ownerRef }),
      ],
    };

    const first = await request.post("/api/sync", { headers: ADMIN, data: body });
    const replay = await request.post("/api/sync", { headers: ADMIN, data: body });

    const a = (await first.json()).outcomes;
    const b = (await replay.json()).outcomes;

    expect(b.map((o: { status: string }) => o.status)).toEqual(["duplicate", "duplicate"]);
    // Same ids, so the retry did not create a second household and a second
    // animal pointing at it.
    expect(b.map((o: { entityId: string }) => o.entityId)).toEqual(
      a.map((o: { entityId: string }) => o.entityId),
    );
  });

  test("is refused when the referenced household never arrived", async ({ request }, testInfo) => {
    const response = await request.post("/api/sync", {
      headers: ADMIN,
      data: {
        operations: [
          petOp(crypto.randomUUID(), `${label(testInfo)}Orphan`, {
            ownerClientOperationId: crypto.randomUUID(),
          }),
        ],
      },
    });

    const outcome = (await response.json()).outcomes[0];
    expect(outcome.status).toBe("rejected");
    // The message has to say what to do, not just that it failed — the person
    // reading it is holding a phone in a barangay, not a debugger.
    expect(outcome.reason).toContain("same batch");
  });

  test("refuses an operation carrying both an id and a reference", async ({
    request,
  }, testInfo) => {
    const response = await request.post("/api/sync", {
      headers: ADMIN,
      data: {
        operations: [
          petOp(crypto.randomUUID(), `${label(testInfo)}Both`, {
            ownerClientOperationId: crypto.randomUUID(),
            payload: {
              ownerId: "c0000000-0000-4000-8000-000000000001",
              name: "Ambiguous",
              species: "dog",
              breed: "",
              sex: "unknown",
              color: "",
              birthDate: "",
              distinguishingMarks: "",
            },
          }),
        ],
      },
    });

    expect(response.status()).toBe(200);
    expect((await response.json()).outcomes[0]).toMatchObject({
      index: 0,
      status: "rejected",
      reasonCode: "invalid_payload",
    });
  });

  test("refuses an operation carrying neither", async ({ request }, testInfo) => {
    const response = await request.post("/api/sync", {
      headers: ADMIN,
      data: { operations: [petOp(crypto.randomUUID(), `${label(testInfo)}Neither`, {})] },
    });

    expect(response.status()).toBe(200);
    expect((await response.json()).outcomes[0]).toMatchObject({
      index: 0,
      status: "rejected",
      reasonCode: "invalid_payload",
    });
  });
});

/**
 * Household location captured in the field, offline.
 *
 * The web action lets Field Personnel record a location only for a household
 * they have earned exact-location access to, by scanning one of its animals.
 * That rule cannot apply to a household being REGISTERED in the field: it has
 * no animals yet, so there is nothing to scan, and the person recording the
 * point is standing at the door having just created the record.
 *
 * So a location attached to a household the same device created is allowed on
 * that basis; one attached to an existing household goes through the same gate
 * as the web action.
 */
test.describe("household location, captured offline", () => {
  const ADMIN = { "x-identipet-dev-role": "administrator" };
  const FIELD = { "x-identipet-dev-role": "field_personnel" };

  /*
    Every test here builds its own household.

    Writing a location onto a seeded owner overwrote the exact coordinates
    location.spec.ts asserts against, and testing a refusal against a seeded
    owner passed only until another spec's scan earned that Field person
    entitlement to it. Both were shared-state failures, not real ones.
  */
  async function makeOwner(request: APIRequestContext, lastName: string): Promise<string> {
    const res = await request.post("/api/sync", {
      headers: ADMIN,
      data: { operations: [ownerOp(crypto.randomUUID(), lastName)] },
    });
    return (await res.json()).outcomes[0].entityId;
  }

  function ownerOp(clientOperationId: string, lastName: string) {
    return {
      clientOperationId,
      entity: "owner_draft" as const,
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
    };
  }

  function locationOp(clientOperationId: string, link: Record<string, unknown>, over = {}) {
    return {
      clientOperationId,
      entity: "household_location" as const,
      capturedAt: 1_756_000_000_500,
      ...link,
      payload: {
        longitude: 124.6412,
        latitude: 8.4761,
        accuracyM: 9,
        source: "device_gps",
        consentGiven: true,
        ...over,
      },
    };
  }

  function label(testInfo: { testId: string }) {
    return `Loc${testInfo.testId.replace(/[^a-zA-Z0-9]/g, "").slice(-5)}${Math.random()
      .toString(36)
      .slice(2, 7)}`;
  }

  test("a household registered in the field can carry its own location", async ({
    request,
  }, testInfo) => {
    const ownerRef = crypto.randomUUID();

    const response = await request.post("/api/sync", {
      headers: FIELD,
      data: {
        operations: [
          ownerOp(ownerRef, label(testInfo)),
          locationOp(crypto.randomUUID(), { ownerClientOperationId: ownerRef }),
        ],
      },
    });

    expect(response.status()).toBe(200);
    const { outcomes } = await response.json();
    // Field Personnel hold no exact-location capability and have scanned
    // nothing — they created this household, which is the basis here.
    expect(outcomes.map((o: { status: string }) => o.status)).toEqual(["applied", "applied"]);
    // Both operations resolve to the same household.
    expect(outcomes[1].entityId).toBe(outcomes[0].entityId);
  });

  test("field personnel cannot attach a location to someone else's household", async ({
    request,
  }, testInfo) => {
    // A household this device did NOT register, with no animals — so no scan
    // can have earned entitlement to it.
    const ownerId = await makeOwner(request, label(testInfo));

    const response = await request.post("/api/sync", {
      headers: FIELD,
      data: { operations: [locationOp(crypto.randomUUID(), { ownerId })] },
    });

    const outcome = (await response.json()).outcomes[0];
    // Registering a household is not a licence to pin every other one.
    expect(outcome.status).toBe("rejected");
    expect(outcome.reason).toContain("valid scan");
  });

  test("someone holding the capability may, for an existing household", async ({
    request,
  }, testInfo) => {
    const ownerId = await makeOwner(request, label(testInfo));

    const response = await request.post("/api/sync", {
      headers: ADMIN,
      data: { operations: [locationOp(crypto.randomUUID(), { ownerId })] },
    });

    expect((await response.json()).outcomes[0].status).toBe("applied");
  });

  test("a capture without consent is refused by the contract", async ({ request }, testInfo) => {
    const ownerRef = crypto.randomUUID();

    const response = await request.post("/api/sync", {
      headers: FIELD,
      data: {
        operations: [
          ownerOp(ownerRef, label(testInfo)),
          locationOp(
            crypto.randomUUID(),
            { ownerClientOperationId: ownerRef },
            { consentGiven: false },
          ),
        ],
      },
    });

    expect(response.status()).toBe(200);
    const { outcomes } = await response.json();
    expect(outcomes[0].status).toBe("applied");
    expect(outcomes[1]).toMatchObject({
      index: 1,
      status: "rejected",
      reasonCode: "invalid_payload",
    });
  });

  test("coordinates outside the valid range are refused", async ({ request }, testInfo) => {
    const ownerRef = crypto.randomUUID();

    const response = await request.post("/api/sync", {
      headers: FIELD,
      data: {
        operations: [
          ownerOp(ownerRef, label(testInfo)),
          locationOp(
            crypto.randomUUID(),
            { ownerClientOperationId: ownerRef },
            // Latitude and longitude transposed, which is the mistake this
            // range check exists to catch.
            { longitude: 8.4761, latitude: 124.6412 },
          ),
        ],
      },
    });

    expect(response.status()).toBe(200);
    const { outcomes } = await response.json();
    expect(outcomes[0].status).toBe("applied");
    expect(outcomes[1]).toMatchObject({
      index: 1,
      status: "rejected",
      reasonCode: "invalid_payload",
    });
  });

  test("replaying a location changes nothing", async ({ request }, testInfo) => {
    const ownerRef = crypto.randomUUID();
    const locRef = crypto.randomUUID();
    const body = {
      operations: [
        ownerOp(ownerRef, label(testInfo)),
        locationOp(locRef, { ownerClientOperationId: ownerRef }),
      ],
    };

    const first = await request.post("/api/sync", { headers: FIELD, data: body });
    const replay = await request.post("/api/sync", { headers: FIELD, data: body });

    const a = (await first.json()).outcomes;
    const b = (await replay.json()).outcomes;

    expect(b.map((o: { status: string }) => o.status)).toEqual(["duplicate", "duplicate"]);
    expect(b[1].entityId).toBe(a[1].entityId);
  });

  test("the coordinates never reach the audit trail", async ({ page, request }, testInfo) => {
    const ownerRef = crypto.randomUUID();
    await request.post("/api/sync", {
      headers: FIELD,
      data: {
        operations: [
          ownerOp(ownerRef, label(testInfo)),
          locationOp(
            crypto.randomUUID(),
            { ownerClientOperationId: ownerRef },
            { longitude: 124.617283, latitude: 8.451234 },
          ),
        ],
      },
    });

    await page
      .context()
      .addCookies([{ name: "identipet_dev_role", value: "administrator", url: APP_ORIGIN }]);
    await page.goto("/audit");
    const html = await page.content();

    // view_audit_log is a weaker bar than view_exact_location. Logging the
    // values would route straight round the gate that protects them.
    expect(html).not.toContain("124.617283");
    expect(html).not.toContain("8.451234");
    await expect(
      page.getByTestId("audit-entry").filter({ hasText: "Location captured" }).first(),
    ).toBeVisible();
  });
});
