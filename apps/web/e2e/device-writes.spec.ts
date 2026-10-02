import { test, expect, type APIRequestContext } from "@playwright/test";

/**
 * The writes the field app can now make, and the rules they carry with them.
 *
 * Editing, archiving, correcting a vaccination, maintaining a tag and changing
 * your own password were console-only. The phone could create a record and
 * never fix one, so an officer told at the gate that the dog is four, not two,
 * wrote it on paper for somebody to retype.
 *
 * Each route duplicates a rule the console already enforces, and a duplicated
 * rule is one that can drift. So these tests are almost entirely about the
 * refusals: the optimistic version, the reason minimums, the capability gates,
 * and the two places where the console is deliberately LENIENT — an archive
 * reason is optional, and taking a numbered blank out of a drawer is not the
 * same event as retiring a collar off an animal.
 *
 * They run against the fixtures server, where the dev role header selects who
 * is asking.
 */

const ROLE = "x-identipet-dev-role";
const STAFF = { [ROLE]: "veterinary_staff" };
const FIELD = { [ROLE]: "field_personnel" };
/*
  Tags are ISSUED as the administrator fixture, not as staff.

  Issuing is rate limited per person, thirty a minute, and every spec that
  issues as the staff fixture shares that one budget. Once the suite got fast
  enough to run them all inside a minute, this file's issues pushed the shared
  budget over and tags.spec started getting 429s for tests that had nothing to
  do with it. The administrator holds manage_tags too and has its own budget.
*/
const ISSUER = { [ROLE]: "administrator" };

const REASON = "The household corrected this at the gate.";

async function freshOwner(request: APIRequestContext, label: string): Promise<string> {
  const response = await request.post("/api/sync", {
    headers: STAFF,
    data: {
      operations: [
        {
          clientOperationId: crypto.randomUUID(),
          entity: "owner_draft",
          capturedAt: 1_756_000_000_000,
          payload: {
            firstName: "Write",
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
  return (await response.json()).outcomes[0].entityId;
}

async function freshPet(
  request: APIRequestContext,
  label: string,
  ownerId?: string,
): Promise<{ petId: string; ownerId: string }> {
  const owner = ownerId ?? (await freshOwner(request, label));

  const response = await request.post("/api/sync", {
    headers: STAFF,
    data: {
      operations: [
        {
          clientOperationId: crypto.randomUUID(),
          entity: "pet_draft",
          capturedAt: 1_756_000_000_001,
          payload: {
            ownerId: owner,
            name: `Write${label}`,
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

  return { petId: (await response.json()).outcomes[0].entityId, ownerId: owner };
}

function label(testInfo: { testId: string }) {
  return testInfo.testId.replace(/[^a-z0-9]/gi, "").slice(-8);
}

async function petDetail(request: APIRequestContext, petId: string) {
  const response = await request.get(`/api/pets/${petId}`, { headers: STAFF });
  expect(response.status()).toBe(200);
  return response.json();
}

function petEdit(detail: { ownerId: string }, over: Record<string, unknown> = {}) {
  return {
    ownerId: detail.ownerId,
    name: "Renamed",
    species: "dog",
    breed: "",
    sex: "unknown",
    color: "",
    birthDate: "",
    distinguishingMarks: "",
    ...over,
  };
}

test.describe("POST /api/pets/:id/update", () => {
  test("refuses a caller with no credential at all", async ({ request }, testInfo) => {
    const { petId } = await freshPet(request, label(testInfo));

    const response = await request.post(`/api/pets/${petId}/update`, {
      data: { ...petEdit({ ownerId: "x" }), baseVersion: 1 },
    });
    expect(response.status()).toBe(401);
  });

  test("saves a draft and bumps its version", async ({ request }, testInfo) => {
    const { petId } = await freshPet(request, label(testInfo));
    const before = await petDetail(request, petId);

    const response = await request.post(`/api/pets/${petId}/update`, {
      headers: STAFF,
      data: { ...petEdit(before, { color: "brindle" }), baseVersion: before.version },
    });
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toContain("no-store");

    const after = await petDetail(request, petId);
    expect(after.color).toBe("brindle");
    expect(after.version).toBeGreaterThan(before.version);
  });

  /*
    The point of the version. Two people amending the same animal must not
    overwrite each other in silence — the second is told to look first, and is
    handed the version to reopen on.
  */
  test("refuses a write against a stale version", async ({ request }, testInfo) => {
    const { petId } = await freshPet(request, label(testInfo));
    const before = await petDetail(request, petId);

    const first = await request.post(`/api/pets/${petId}/update`, {
      headers: STAFF,
      data: { ...petEdit(before, { color: "black" }), baseVersion: before.version },
    });
    expect(first.status()).toBe(200);

    const second = await request.post(`/api/pets/${petId}/update`, {
      headers: STAFF,
      data: { ...petEdit(before, { color: "white" }), baseVersion: before.version },
    });
    expect(second.status()).toBe(409);

    const body = await second.json();
    expect(body.message).toMatch(/someone else/i);
    expect(body.currentVersion).toBeGreaterThan(before.version);

    // And the first write stands. A conflict must not be a partial write.
    expect((await petDetail(request, petId)).color).toBe("black");
  });

  test("reports bad fields field by field", async ({ request }, testInfo) => {
    const { petId } = await freshPet(request, label(testInfo));
    const before = await petDetail(request, petId);

    const response = await request.post(`/api/pets/${petId}/update`, {
      headers: STAFF,
      data: { ...petEdit(before, { name: "" }), baseVersion: before.version },
    });
    expect(response.status()).toBe(400);
    expect((await response.json()).fieldErrors.name).toBeTruthy();
  });
});

test.describe("POST /api/owners/:id/update", () => {
  test("saves the name in parts", async ({ request }, testInfo) => {
    const ownerId = await freshOwner(request, label(testInfo));
    const before = await (await request.get(`/api/owners/${ownerId}`, { headers: STAFF })).json();

    const response = await request.post(`/api/owners/${ownerId}/update`, {
      headers: STAFF,
      data: {
        firstName: "Maria",
        middleName: "Luz",
        lastName: before.lastName,
        contactNumber: "",
        email: "",
        addressLine: "12 Example Street",
        barangayId: "",
        baseVersion: before.version,
      },
    });
    expect(response.status()).toBe(200);

    const after = await (await request.get(`/api/owners/${ownerId}`, { headers: STAFF })).json();
    expect(after.firstName).toBe("Maria");
    expect(after.middleName).toBe("Luz");
    expect(after.addressLine).toBe("12 Example Street");
  });
});

test.describe("POST /api/pets/:id/archive", () => {
  test("refuses field personnel", async ({ request }, testInfo) => {
    const { petId } = await freshPet(request, label(testInfo));

    const response = await request.post(`/api/pets/${petId}/archive`, {
      headers: FIELD,
      data: { archived: true, reason: REASON },
    });
    expect(response.status()).toBe(403);
  });

  /*
    The reason is OPTIONAL, which is the register's own decision rather than an
    omission here: somebody made to type something to get past a form types
    "duplicate" whether or not it is one.
  */
  test("archives with no reason at all", async ({ request }, testInfo) => {
    const { petId } = await freshPet(request, label(testInfo));

    const response = await request.post(`/api/pets/${petId}/archive`, {
      headers: STAFF,
      data: { archived: true },
    });
    expect(response.status()).toBe(200);

    const detail = await petDetail(request, petId);
    expect(detail.archivedAt).toBeTruthy();
    expect(detail.archiveReason).toBeNull();
  });

  /*
    A live collar on an archived animal would still resolve and open a record
    nobody can find. The console revokes it in the same action; so does this.
  */
  test("deactivates the animal's live tag as it archives", async ({ request }, testInfo) => {
    const { petId } = await freshPet(request, label(testInfo));

    const issued = await request.post("/api/tags/issue", { headers: ISSUER, data: { petId } });
    expect(issued.status()).toBe(201);

    const archived = await request.post(`/api/pets/${petId}/archive`, {
      headers: STAFF,
      data: { archived: true, reason: "Animal died; collar returned." },
    });
    expect(archived.status()).toBe(200);
    expect((await archived.json()).message).toMatch(/deactivated/i);

    const detail = await petDetail(request, petId);
    expect(detail.tags.every((tag: { status: string }) => tag.status === "revoked")).toBe(true);
  });

  test("restores, and refuses to restore what is not archived", async ({ request }, testInfo) => {
    const { petId } = await freshPet(request, label(testInfo));

    const tooSoon = await request.post(`/api/pets/${petId}/archive`, {
      headers: STAFF,
      data: { archived: false },
    });
    expect(tooSoon.status()).toBe(422);

    await request.post(`/api/pets/${petId}/archive`, {
      headers: STAFF,
      data: { archived: true, reason: REASON },
    });

    const restored = await request.post(`/api/pets/${petId}/archive`, {
      headers: STAFF,
      data: { archived: false },
    });
    expect(restored.status()).toBe(200);
    expect((await petDetail(request, petId)).archivedAt).toBeNull();
  });
});

test.describe("POST /api/owners/:id/archive", () => {
  /*
    The refusal that matters. An archived household with live animals leaves
    those animals findable by scan with nobody to contact — which for a rabies
    programme is the one lookup that must not fail.
  */
  test("refuses a household that still has animals, and says how many", async ({
    request,
  }, testInfo) => {
    const { ownerId } = await freshPet(request, label(testInfo));

    const response = await request.post(`/api/owners/${ownerId}/archive`, {
      headers: STAFF,
      data: { archived: true, reason: REASON },
    });
    expect(response.status()).toBe(422);

    const body = await response.json();
    expect(body.error).toBe("has_pets");
    expect(body.message).toMatch(/1 registered animal/i);
  });

  test("archives an empty household", async ({ request }, testInfo) => {
    const ownerId = await freshOwner(request, label(testInfo));

    const response = await request.post(`/api/owners/${ownerId}/archive`, {
      headers: STAFF,
      data: { archived: true, reason: REASON },
    });
    expect(response.status()).toBe(200);

    const detail = await (await request.get(`/api/owners/${ownerId}`, { headers: STAFF })).json();
    expect(detail.archivedAt).toBeTruthy();
    expect(detail.archiveReason).toBe(REASON);
  });
});

test.describe("POST /api/vaccinations/:id/correction", () => {
  async function vaccinated(request: APIRequestContext, petId: string) {
    const response = await request.post(`/api/pets/${petId}/vaccinations`, {
      headers: STAFF,
      data: {
        vaccineName: "Rabies",
        dateAdministered: "2026-01-05",
        nextDueDate: "",
        dose: "1 mL",
        manufacturer: "",
        batchLot: "",
        administeredBy: "",
        facility: "",
        notes: "",
      },
    });
    expect(response.status()).toBe(201);

    const detail = await petDetail(request, petId);
    return detail.vaccinations.find((v: { archivedAt: string | null }) => v.archivedAt === null);
  }

  test("demands a reason, unlike archiving", async ({ request }, testInfo) => {
    const { petId } = await freshPet(request, label(testInfo));
    const shot = await vaccinated(request, petId);

    const response = await request.post(`/api/vaccinations/${shot.id}/correction`, {
      headers: STAFF,
      data: { vaccineName: "Rabies", dateAdministered: "2026-01-06", reason: "" },
    });
    expect(response.status()).toBe(400);
    expect((await response.json()).fieldErrors.reason).toBeTruthy();
  });

  /*
    A correction is not an edit. The original stays, marked, and a new row
    takes its place — for a rabies vaccination, overwriting would destroy
    exactly the evidence an audit needs.
  */
  test("keeps the original and marks it superseded", async ({ request }, testInfo) => {
    const { petId } = await freshPet(request, label(testInfo));
    const shot = await vaccinated(request, petId);

    const response = await request.post(`/api/vaccinations/${shot.id}/correction`, {
      headers: STAFF,
      data: {
        vaccineName: "Rabies",
        dateAdministered: "2026-01-06",
        nextDueDate: "",
        dose: "1 mL",
        manufacturer: "",
        batchLot: "",
        administeredBy: "",
        facility: "",
        notes: "",
        reason: "The date was written down wrong at the clinic.",
      },
    });
    expect(response.status()).toBe(200);

    const detail = await petDetail(request, petId);
    const original = detail.vaccinations.find((v: { id: string }) => v.id === shot.id);
    expect(original.archivedAt).toBeTruthy();

    const current = detail.vaccinations.filter(
      (v: { archivedAt: string | null }) => v.archivedAt === null,
    );
    expect(current).toHaveLength(1);
    expect(current[0].dateAdministered).toBe("2026-01-06");
  });

  test("refuses somebody who may not manage vaccinations", async ({ request }, testInfo) => {
    const { petId } = await freshPet(request, label(testInfo));
    const shot = await vaccinated(request, petId);

    const response = await request.post(`/api/vaccinations/${shot.id}/correction`, {
      headers: FIELD,
      data: { vaccineName: "Rabies", dateAdministered: "2026-01-06", reason: REASON },
    });
    expect(response.status()).toBe(403);
  });
});

test.describe("POST /api/tags/:id/action", () => {
  const NO_SUCH_TAG = "00000000-0000-4000-8000-000000000000";

  async function tagged(request: APIRequestContext, petId: string) {
    const response = await request.post("/api/tags/issue", { headers: ISSUER, data: { petId } });
    expect(response.status()).toBe(201);
    return response.json() as Promise<{ tagId: string; payload: string }>;
  }

  test("refuses field personnel", async ({ request }) => {
    // Refused before the tag is looked up, so no tag needs issuing for it —
    // which keeps this file off the per-person issuing budget other specs share.
    const tagId = NO_SUCH_TAG;

    const response = await request.post(`/api/tags/${tagId}/action`, {
      headers: FIELD,
      data: { action: "deactivate", reason: "Collar was cut off and lost." },
    });
    expect(response.status()).toBe(403);
  });

  test("demands ten characters before retiring a collar", async ({ request }) => {
    // Refused before the tag is looked up, so no tag needs issuing for it —
    // which keeps this file off the per-person issuing budget other specs share.
    const tagId = NO_SUCH_TAG;

    const response = await request.post(`/api/tags/${tagId}/action`, {
      headers: STAFF,
      data: { action: "deactivate", reason: "lost" },
    });
    expect(response.status()).toBe(400);
  });

  /*
    Replacing hands back a payload ONCE — the only response in the system that
    carries a secret — and the replacement is not live until it is read back.
  */
  test("replaces with a payload that must then be verified", async ({ request }, testInfo) => {
    const { petId } = await freshPet(request, label(testInfo));
    const { tagId } = await tagged(request, petId);

    const replaced = await request.post(`/api/tags/${tagId}/action`, {
      headers: STAFF,
      data: { action: "replace", reason: "The collar broke on a fence." },
    });
    expect(replaced.status()).toBe(201);
    expect(replaced.headers()["cache-control"]).toContain("no-store");

    const body = await replaced.json();
    expect(body.payload).toMatch(/^identipet:v1:[0-9a-f]{32}$/);

    const detail = await petDetail(request, petId);
    const fresh = detail.tags.find((tag: { id: string }) => tag.id === body.tagId);
    expect(fresh.status).toBe("issued");

    // A different tag's code must not pass for this one.
    const wrong = await request.post(`/api/tags/${body.tagId}/action`, {
      headers: STAFF,
      data: { action: "verify", payload: `identipet:v1:${"a".repeat(32)}` },
    });
    expect(wrong.status()).toBe(422);
    expect((await wrong.json()).message).toMatch(/different tag/i);

    const verified = await request.post(`/api/tags/${body.tagId}/action`, {
      headers: STAFF,
      data: { action: "verify", payload: body.payload },
    });
    expect(verified.status()).toBe(200);

    const after = await petDetail(request, petId);
    expect(after.tags.find((tag: { id: string }) => tag.id === body.tagId).status).toBe("active");
    expect(after.tags.find((tag: { id: string }) => tag.id === tagId).status).toBe("replaced");
  });

  test("says which way a payload was unreadable", async ({ request }, testInfo) => {
    const { petId } = await freshPet(request, label(testInfo));
    const { tagId } = await tagged(request, petId);

    const response = await request.post(`/api/tags/${tagId}/action`, {
      headers: STAFF,
      data: { action: "verify", payload: "CDO-000001" },
    });
    expect(response.status()).toBe(400);
    expect((await response.json()).error).toBe("unreadable");
  });

  /*
    A numbered blank in a drawer is not a collar on an animal. Removing one
    takes an optional reason, as the console's Tag Storage does — and a tag
    that IS on an animal is refused here and pointed at the animal's record.
  */
  test("removes a stock tag without a reason, and restores it", async ({ request }) => {
    const issued = await request.post("/api/tags/stock", { headers: ISSUER, data: {} });
    expect(issued.status()).toBe(201);
    const { tagId } = await issued.json();

    const removed = await request.post(`/api/tags/${tagId}/action`, {
      headers: STAFF,
      data: { action: "remove" },
    });
    expect(removed.status()).toBe(200);

    const stock = await (await request.get("/api/tags/stock", { headers: STAFF })).json();
    expect(stock.rows.some((row: { id: string }) => row.id === tagId)).toBe(false);

    const archive = await (await request.get("/api/archive", { headers: STAFF })).json();
    expect(archive.tags.some((row: { id: string }) => row.id === tagId)).toBe(true);

    const restored = await request.post(`/api/tags/${tagId}/action`, {
      headers: STAFF,
      data: { action: "restore" },
    });
    expect(restored.status()).toBe(200);

    const again = await (await request.get("/api/tags/stock", { headers: STAFF })).json();
    expect(again.rows.some((row: { id: string }) => row.id === tagId)).toBe(true);
  });

  test("refuses to remove a tag that is on an animal", async ({ request }, testInfo) => {
    const { petId } = await freshPet(request, label(testInfo));
    const { tagId } = await tagged(request, petId);

    const response = await request.post(`/api/tags/${tagId}/action`, {
      headers: STAFF,
      data: { action: "remove" },
    });
    expect(response.status()).toBe(422);
    expect((await response.json()).message).toMatch(/pet's record/i);
  });

  test("rejects an action it does not know", async ({ request }) => {
    // Refused before the tag is looked up, so no tag needs issuing for it —
    // which keeps this file off the per-person issuing budget other specs share.
    const tagId = NO_SUCH_TAG;

    const response = await request.post(`/api/tags/${tagId}/action`, {
      headers: STAFF,
      data: { action: "delete", reason: "Wishful thinking here." },
    });
    expect(response.status()).toBe(400);
  });
});

test.describe("GET /api/archive", () => {
  /*
    Field personnel may restore neither records nor tags, so they are refused
    outright rather than handed three empty lists — which would read as "the
    archive is empty" rather than "this is not yours".
  */
  test("refuses field personnel", async ({ request }) => {
    const response = await request.get("/api/archive", { headers: FIELD });
    expect(response.status()).toBe(403);
  });

  test("refuses a caller with no credential at all", async ({ request }) => {
    const response = await request.get("/api/archive", { headers: {} });
    expect(response.status()).toBe(401);
  });

  test("lists an archived animal with its household", async ({ request }, testInfo) => {
    const { petId } = await freshPet(request, label(testInfo));
    await request.post(`/api/pets/${petId}/archive`, {
      headers: STAFF,
      data: { archived: true, reason: REASON },
    });

    const response = await request.get("/api/archive", { headers: STAFF });
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toContain("private");

    const body = await response.json();
    const row = body.pets.find((pet: { id: string }) => pet.id === petId);
    expect(row).toBeTruthy();
    expect(row.meta).toContain("Write");
    expect(row.archiveReason).toBe(REASON);
    expect(body.mayRestoreRecords).toBe(true);
  });
});

test.describe("POST /api/account/password", () => {
  /*
    The development role header is not a credential and cannot change a
    password. Said plainly, rather than failing somewhere deeper with a message
    about a missing Supabase URL.
  */
  test("refuses a caller with no bearer token", async ({ request }) => {
    const response = await request.post("/api/account/password", {
      headers: STAFF,
      data: {
        newPassword: "a-long-enough-passphrase",
        confirmPassword: "a-long-enough-passphrase",
      },
    });
    expect(response.status()).toBe(401);
    expect((await response.json()).message).toMatch(/sign in/i);
  });

  test("refuses a caller with no credential at all", async ({ request }) => {
    const response = await request.post("/api/account/password", {
      data: { newPassword: "x", confirmPassword: "x" },
    });
    expect(response.status()).toBe(401);
  });
});
