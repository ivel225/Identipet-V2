import { test, expect, type APIRequestContext } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { ACCOUNTS, PASSWORD, statePath } from "./support/accounts";

/**
 * The offline sync endpoint, end to end, against PostgreSQL.
 *
 * This is the one path in the application with no browser anywhere in it. A
 * phone in a barangay signs in against GoTrue, gets a bearer token, and posts
 * a batch of captured work to `/api/sync`, which calls `apply_sync_operation`
 * — an INVOKER function, so every policy still decides.
 *
 * Nothing had ever exercised that whole chain. `check:db` calls the RPC
 * directly in SQL, as the database's own superuser-adjacent test role, with no
 * HTTP request, no token, and no Next.js route in front of it. The fixtures
 * suite posts to the route but reaches an in-memory Map, where the ledger is
 * an object and `auth.uid()` does not exist. Each half was covered and the
 * seam between them was not — and the seam is where this project has found
 * every one of its defects.
 *
 * What only shows up here:
 *
 *   * whether a bearer token actually authenticates a write, rather than a
 *     cookie session doing the work unnoticed;
 *   * whether `authenticated` — not the test role — is permitted to insert
 *     into `owners`, `pets` and `sync_operations` through the function;
 *   * whether the ledger's UNIQUE constraint is what makes a replay idempotent,
 *     rather than a JavaScript Map that a restart would empty;
 *   * whether the audit entry the function writes in the same transaction is
 *     accepted by `record_audit`'s own policy for a field worker holding a
 *     token, and names what actually happened.
 *
 * ## No cookies, deliberately
 *
 * `storageState` is cleared to nothing. The other specs here run signed in,
 * and a stray session cookie on these requests would let `getApiViewer` answer
 * from the cookie jar — the assertions would still pass and would prove
 * nothing whatsoever about the token path the phone actually uses.
 */

/**
 * What the first test registered, for the readback test to look for.
 *
 * Module state between two tests rather than one longer test, because the two
 * halves need different credentials: the send is a device with a bearer token
 * and no cookies, the readback is a signed-in administrator in a browser.
 * `workers: 1` and `fullyParallel: false` in this config are what make the
 * order dependable; the readback skips itself rather than failing if the send
 * did not get that far, so one failure does not report as two.
 */
let registered: { last: string; ownerId: string; petId: string } | null = null;

/** Sign in the way the field app does, and hand back the bearer token. */
async function signIn(request: APIRequestContext, role: keyof typeof ACCOUNTS): Promise<string> {
  const response = await request.post("/api/auth/token", {
    data: { grant: "password", email: ACCOUNTS[role].email, password: PASSWORD },
  });

  expect(
    response.status(),
    `${ACCOUNTS[role].email} could not sign in: ${await response.text()}`,
  ).toBe(200);

  const session = (await response.json()) as { accessToken?: string; role?: string };
  expect(session.accessToken, "no access token in the session response").toBeTruthy();
  expect(session.role).toBe(role);

  return session.accessToken!;
}

interface Outcome {
  clientOperationId: string;
  status: "applied" | "duplicate" | "rejected" | "failed";
  entityId?: string;
  reason?: string;
}

async function postBatch(
  request: APIRequestContext,
  token: string,
  operations: unknown[],
): Promise<Outcome[]> {
  const response = await request.post("/api/sync", {
    headers: { Authorization: `Bearer ${token}` },
    data: { operations },
  });

  expect(response.status(), `sync refused the batch: ${await response.text()}`).toBe(200);

  const body = (await response.json()) as { outcomes: Outcome[] };
  return body.outcomes;
}

test.describe("a device draining its outbox", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("commits edits and archives with version checks and scoped receipts", async ({
    request,
  }) => {
    const vet = await signIn(request, "veterinary_staff");
    const field = await signIn(request, "field_personnel");
    const ownerDraft = {
      clientOperationId: randomUUID(),
      entity: "owner_draft",
      capturedAt: Date.now(),
      payload: {
        firstName: "Phase",
        middleName: "Two",
        lastName: `Household${Date.now()}`,
        contactNumber: "",
        email: "",
        addressLine: "",
        barangayId: "",
      },
    };
    const [created] = await postBatch(request, field, [ownerDraft]);
    expect(created.status).toBe("applied");
    const ownerId = created.entityId;
    const update = {
      clientOperationId: randomUUID(),
      entity: "owner_update",
      capturedAt: Date.now(),
      ownerId,
      baseVersion: 1,
      payload: { firstName: "Updated", middleName: null },
    };
    expect(await postBatch(request, field, [update])).toMatchObject([
      { status: "rejected", reasonCode: "forbidden" },
    ]);
    const [applied] = await postBatch(request, vet, [update]);
    expect(applied).toMatchObject({ status: "applied", entityId: ownerId, version: 2 });
    expect(
      await postBatch(request, vet, [{ ...update, clientOperationId: randomUUID() }]),
    ).toMatchObject([{ status: "rejected", reasonCode: "conflict", currentVersion: 2 }]);

    const headers = { Authorization: `Bearer ${vet}` };
    const browse = await request.get("/api/owners/search", {
      headers,
      params: { q: ownerDraft.payload.lastName },
    });
    expect(await browse.json()).toMatchObject({
      rows: [
        {
          id: ownerId,
          version: 2,
          firstName: "Updated",
          middleName: null,
          lastName: ownerDraft.payload.lastName,
        },
      ],
    });
    const archive = {
      ...update,
      clientOperationId: randomUUID(),
      entity: "owner_archive",
      baseVersion: 2,
      payload: { reason: "Test archive" },
    };
    expect(await postBatch(request, vet, [archive, update])).toMatchObject([
      { status: "applied", version: 3 },
      { ...applied, index: 1, status: "duplicate" },
    ]);
    const lookup = await request.post("/api/sync/receipts", {
      headers,
      data: { clientOperationIds: [update.clientOperationId] },
    });
    expect(await lookup.json()).toMatchObject({
      receipts: [{ status: "applied", entityId: ownerId, version: 2 }],
    });
  });

  /**
   * A round in airplane mode, drained in one go.
   *
   * HANDOFF §9 asks somebody to capture five households with the radio off,
   * reconnect, and confirm five arrive. This is the half of that which does
   * not need a phone: five captures reaching a real database through the real
   * endpoint, in order, followed by the replay a flaky connection produces.
   *
   * It does NOT tick that box. What a device adds is whether the queue
   * survived the radio being off and the app being closed, which is storage
   * and operating-system behaviour, not contract behaviour. This narrows the
   * manual check to exactly that.
   */
  test("drains a whole round of five households, and a replay adds none", async ({ request }) => {
    const token = await signIn(request, "field_personnel");

    const round = `Round${Date.now()}`;
    const captures = Array.from({ length: 5 }, (_, index) => ({
      clientOperationId: randomUUID(),
      entity: "owner_draft" as const,
      // Captured over an hour of walking, which is the order they must keep.
      capturedAt: Date.now() - (60 - index * 10) * 60 * 1000,
      payload: {
        firstName: `House${index + 1}`,
        middleName: "",
        lastName: round,
        contactNumber: "09171234567",
        email: "",
        addressLine: `${index + 1} Sitio Bagong Buhay`,
        barangayId: "",
      },
    }));

    const first = await postBatch(request, token, captures);
    expect(first).toHaveLength(5);
    expect(
      first.every((outcome) => outcome.status === "applied"),
      `not every capture was applied: ${JSON.stringify(first)}`,
    ).toBe(true);

    // Five distinct households, not one household five times.
    const ids = new Set(first.map((outcome) => outcome.entityId));
    expect(ids.size, "the five captures collapsed into fewer records").toBe(5);

    /*
      And the replay. A device that loses signal while the response is coming
      back has no way to know the batch landed, so it sends the same five
      again — with the same operation ids, which is what makes the second send
      a no-op rather than five more households.
    */
    const replay = await postBatch(request, token, captures);
    expect(replay.every((outcome) => outcome.status === "duplicate")).toBe(true);
    expect(
      replay.map((outcome) => outcome.entityId),
      "a replay pointed at different records",
    ).toEqual(first.map((outcome) => outcome.entityId));
  });

  test("registers a household, its animal and its location in one batch", async ({ request }) => {
    const token = await signIn(request, "field_personnel");

    // Unique per run: this suite does not reset the database between runs, so
    // a fixed surname would collide with yesterday's household.
    const last = `Sync${Date.now()}`;
    const ownerOp = randomUUID();
    const petOp = randomUUID();
    const locationOp = randomUUID();
    const capturedAt = Date.now() - 45 * 60 * 1000;

    const operations = [
      {
        clientOperationId: ownerOp,
        entity: "owner_draft",
        capturedAt,
        payload: {
          firstName: "Rosalinda",
          middleName: "",
          lastName: last,
          contactNumber: "09171234567",
          email: "",
          addressLine: "12 Sitio Bagong Buhay",
          barangayId: "",
        },
      },
      {
        clientOperationId: petOp,
        entity: "pet_draft",
        capturedAt: capturedAt + 60_000,
        /*
          The animal names the OPERATION that creates its household, not an id.
          Offline the household has no server id yet, and this is the whole
          reason that route exists — a field worker who could register a
          household but none of its animals would be using a feature that does
          not do the job it was built for.
        */
        ownerClientOperationId: ownerOp,
        payload: {
          name: "Chichay",
          species: "dog",
          breed: "Aspin",
          sex: "female",
          color: "Brown and white",
          birthDate: "",
          distinguishingMarks: "",
        },
      },
      {
        clientOperationId: locationOp,
        entity: "household_location",
        capturedAt: capturedAt + 120_000,
        ownerClientOperationId: ownerOp,
        payload: {
          longitude: 124.6472,
          latitude: 8.4822,
          accuracyM: 12,
          source: "device_gps",
          consentGiven: true,
        },
      },
    ];

    const outcomes = await postBatch(request, token, operations);

    expect(outcomes).toHaveLength(3);
    for (const outcome of outcomes) {
      expect(outcome.status, `${outcome.clientOperationId}: ${outcome.reason ?? ""}`).toBe(
        "applied",
      );
      expect(outcome.entityId).toBeTruthy();
    }

    /*
      The location's entity id is the HOUSEHOLD's, not a row of its own — the
      point is a column on `owners`. Asserting it here is what proves the
      operation resolved through the ledger to the owner created moments
      earlier, rather than quietly attaching itself to nothing.
    */
    const [owner, pet, location] = outcomes;
    expect(location!.entityId).toBe(owner!.entityId);
    expect(pet!.entityId).not.toBe(owner!.entityId);

    /*
      Handed to the readback test below rather than checked here. Reading the
      register needs a signed-in browser, and this describe block has its
      cookies deliberately cleared — mixing the two would give these requests
      a session and quietly stop testing the token path.
    */
    registered = { last, ownerId: owner!.entityId!, petId: pet!.entityId! };
  });

  test("a replayed batch creates nothing and returns the same ids", async ({ request }) => {
    const token = await signIn(request, "field_personnel");

    const last = `Replay${Date.now()}`;
    const ownerOp = randomUUID();
    const capturedAt = Date.now() - 10 * 60 * 1000;

    const batch = [
      {
        clientOperationId: ownerOp,
        entity: "owner_draft",
        capturedAt,
        payload: {
          firstName: "Teodoro",
          middleName: "",
          lastName: last,
          contactNumber: "09181234567",
          email: "",
          addressLine: "",
          barangayId: "",
        },
      },
    ];

    const first = await postBatch(request, token, batch);
    expect(first[0]!.status).toBe("applied");

    /*
      The same batch again, byte for byte, as a phone that never saw the reply
      would send it. This is the property the whole contract turns on: the
      device CANNOT tell "the request never arrived" from "the reply never came
      back", so it must retry, and a retry must not register the household a
      second time.
    */
    const second = await postBatch(request, token, batch);
    expect(second[0]!.status).toBe("duplicate");
    expect(second[0]!.entityId).toBe(first[0]!.entityId);

    // A third time, because idempotency that holds once and not twice is a
    // race that has not been triggered yet rather than a property.
    const third = await postBatch(request, token, batch);
    expect(third[0]!.status).toBe("duplicate");
    expect(third[0]!.entityId).toBe(first[0]!.entityId);
  });

  /**
   * The refusal, and that it is a refusal rather than a crash.
   *
   * A location for an EXISTING household goes through
   * `can_view_exact_location` — the same gate the web action uses. Field
   * personnel earn that per household by scanning one of its animals, so
   * without a scan this must come back `rejected`: terminal, so the outbox
   * stops retrying, and with a reason a person holding a phone can act on.
   *
   * Getting this wrong in the safe direction would be a device retrying a
   * refusal forever. Getting it wrong in the other direction would let any
   * field worker's phone write coordinates onto any household in the register.
   */
  test("refuses a location for a household nobody scanned, and says so terminally", async ({
    request,
  }) => {
    const token = await signIn(request, "field_personnel");

    // A household created by this same device, then referenced by ID rather
    // than by operation — which is exactly the path an existing household
    // takes, and is the one the entitlement guards.
    const seedOp = randomUUID();
    const [created] = await postBatch(request, token, [
      {
        clientOperationId: seedOp,
        entity: "owner_draft",
        capturedAt: Date.now(),
        payload: {
          firstName: "Marilou",
          middleName: "",
          lastName: `Unscanned${Date.now()}`,
          contactNumber: "",
          email: "",
          addressLine: "",
          barangayId: "",
        },
      },
    ]);
    expect(created!.status).toBe("applied");

    const [refused] = await postBatch(request, token, [
      {
        clientOperationId: randomUUID(),
        entity: "household_location",
        capturedAt: Date.now(),
        ownerId: created!.entityId,
        payload: {
          longitude: 124.6472,
          latitude: 8.4822,
          accuracyM: 8,
          source: "device_gps",
          consentGiven: true,
        },
      },
    ]);

    expect(refused!.status).toBe("rejected");
    expect(refused!.reason).toMatch(/valid scan/i);

    /*
      And the ledger holds nothing for it — a rejection must leave no row, or
      the retry the device is entitled to make would come back `duplicate`
      forever against work that never happened.
    */
    const replay = await postBatch(request, token, [
      {
        clientOperationId: randomUUID(),
        entity: "household_location",
        capturedAt: Date.now(),
        ownerId: created!.entityId,
        payload: {
          longitude: 124.6472,
          latitude: 8.4822,
          accuracyM: 8,
          source: "device_gps",
          consentGiven: true,
        },
      },
    ]);
    expect(replay[0]!.status).toBe("rejected");
  });

  /** No token, no write. The endpoint's whole reason for using getApiViewer. */
  test("refuses a batch carrying no credential", async ({ request }) => {
    const response = await request.post("/api/sync", {
      data: {
        operations: [
          {
            clientOperationId: randomUUID(),
            entity: "owner_draft",
            capturedAt: Date.now(),
            payload: {
              firstName: "Nobody",
              middleName: "",
              lastName: "Anonymous",
              contactNumber: "",
              email: "",
              addressLine: "",
              barangayId: "",
            },
          },
        ],
      },
    });

    expect(response.status()).toBe(401);
  });
});

/**
 * The register, afterwards.
 *
 * A 200 from the endpoint says the function returned. It does not say a row
 * survived the transaction, that the animal is attached to the right
 * household, or that the point landed on the household rather than nowhere.
 * Somebody who was not the device has to be able to see the visit.
 */
test.describe("what the office sees the next morning", () => {
  test.use({ storageState: statePath("administrator") });

  test("the household, its animal and its point are all there", async ({ page }) => {
    test.skip(registered === null, "the batch this reads back did not get sent");
    const { last, ownerId, petId } = registered!;

    await page.goto(`/owners/${ownerId}`);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(last);

    /*
      A field capture is saved VERIFIED: since migration 044 every record is
      the register's record the moment it is saved (the office dropped the
      two-step review). The guarded property stands — the function writes the
      status itself rather than taking it from the payload, so a queued phone
      submission cannot choose its own status. Read from the data attribute rather than the label, the
      way the scan spec reads tag status — the label is presentation and the
      attribute is the claim.
    */
    await expect(page.locator("[data-registration-status]").first()).toHaveAttribute(
      "data-registration-status",
      "verified",
    );

    /*
      The point landed on THIS household, at the coordinates the device sent.
      An administrator holds `view_exact_location`, so the exact figures are
      rendered to six decimal places; anyone without it sees the household with
      no coordinates at all, which is what `map-precision.db.spec.ts` covers.
    */
    await expect(page.getByText("124.647200").first()).toBeVisible();
    await expect(page.getByText("8.482200").first()).toBeVisible();

    /*
      Captured is not verified. The function nulls `location_verified_at` on
      every capture, so a point recorded at a door still waits for somebody
      holding the capability to confirm it.
    */
    await expect(page.getByText("Not yet verified").first()).toBeVisible();

    // The animal is attached to THIS household, which is what resolving
    // through the ledger was for.
    await expect(page.getByRole("link", { name: /Chichay/ }).first()).toBeVisible();

    await page.goto(`/pets/${petId}`);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Chichay");
    await expect(page.getByText(last).first()).toBeVisible();
  });
});

/**
 * The synced location reaches the audit trail.
 *
 * This used to be a second request: `applyBatch` called `record()` after the
 * function returned. Since migration 033, `write_household_location` writes
 * the entry itself, in the same transaction as the point, through
 * `record_audit` — a policy of its own, evaluated for a field worker on a
 * bearer token. A capture whose entry is refused, or whose entry names the
 * wrong thing, leaves the register holding a household point the trail
 * misdescribes, and every screen looks correct.
 *
 * Read back as an administrator through the browser, because `view_audit_log`
 * is what the trail is gated on and the device does not hold it.
 */
test.describe("what the trail says about a synced capture", () => {
  test.use({ storageState: statePath("administrator") });

  test("records the capture, attributed to the field worker who sent it", async ({
    request,
    page,
  }) => {
    const token = await signIn(request, "field_personnel");

    const ownerOp = randomUUID();
    const last = `Audited${Date.now()}`;

    const outcomes = await postBatch(request, token, [
      {
        clientOperationId: ownerOp,
        entity: "owner_draft",
        capturedAt: Date.now() - 5 * 60 * 1000,
        payload: {
          firstName: "Corazon",
          middleName: "",
          lastName: last,
          contactNumber: "",
          email: "",
          addressLine: "",
          barangayId: "",
        },
      },
      {
        clientOperationId: randomUUID(),
        entity: "household_location",
        capturedAt: Date.now() - 4 * 60 * 1000,
        ownerClientOperationId: ownerOp,
        payload: {
          longitude: 124.65,
          latitude: 8.48,
          accuracyM: 15,
          source: "device_gps",
          consentGiven: true,
        },
      },
    ]);

    for (const outcome of outcomes) {
      expect(outcome.status, outcome.reason ?? "").toBe("applied");
    }
    const householdId = outcomes[0]!.entityId!;

    await page.goto("/audit");

    /*
      Keyed on the household THIS test created, not on the wording.

      The trail is append-only and this suite never resets the database, so
      "there is an entry saying `synced from a device`" is satisfied by every
      previous run — and it was: the mutation checker reported this guard
      SURVIVED, because deleting the audit write entirely left the assertion
      passing against yesterday's rows. The entity id is unique to this run.
    */
    const entry = page.locator(`[data-testid="audit-entry"][data-entity-id="${householdId}"]`);

    await expect(entry).toBeVisible();
    /*
      The ACTION, not only the reason and the actor. The mutation checker
      reported this SURVIVED with the function filing a successful capture as
      `location.write_refused`: the entry still existed, still carried the
      reason, and still named the field worker. A household new to the
      register has no earlier point, so this is a capture, not a change.
    */
    await expect(entry).toContainText("Location captured");
    await expect(entry).toContainText("synced from a device");
    await expect(entry).toContainText(ACCOUNTS.field_personnel.name);

    /*
      And the coordinates are NOT in it. `view_audit_log` is a weaker bar than
      `view_exact_location`, so a trail that recorded the numbers would be a
      way round the gate that protects them — which is the same shape as the
      column-level revoke this project already had to fix once.
    */
    await expect(entry).not.toContainText("124.65");
    await expect(entry).not.toContainText("8.48");

    // The entry points at the household, so an auditor can follow it.
    expect(householdId).toMatch(/^[0-9a-f-]{36}$/);
  });
});
