import { test, expect, type APIRequestContext } from "@playwright/test";

/**
 * The routes that let the field app do what the console does: staff
 * administration, the scan and audit log, the dashboard's recent scans, and the
 * duplicate check on a household's own record.
 *
 * The point of the staff routes is that they run the SAME rule functions as
 * the console's forms (`@/lib/users/admin`), so these tests check the rules
 * that matter, not just that a route answers: the self-demotion guard, the
 * capability gate, and a one-time password that comes back once.
 */

const ROLE = "x-identipet-dev-role";
const ADMIN = { [ROLE]: "administrator" };
const STAFF = { [ROLE]: "veterinary_staff" };
const FIELD = { [ROLE]: "field_personnel" };

function label(testInfo: { testId: string }) {
  return testInfo.testId.replace(/[^a-z0-9]/gi, "").slice(-8);
}

async function adminProfileId(request: APIRequestContext): Promise<string> {
  const body = await (await request.get("/api/users", { headers: ADMIN })).json();
  const me = body.profiles.find(
    (p: { role: string; active: boolean }) => p.role === "administrator" && p.active,
  );
  return me.id as string;
}

test.describe("GET/POST /api/users", () => {
  test("refuses anyone without manage_users", async ({ request }) => {
    expect((await request.get("/api/users")).status()).toBe(401);
    expect((await request.get("/api/users", { headers: STAFF })).status()).toBe(403);
    expect(
      (await request.post("/api/users", { headers: FIELD, data: { action: "reset" } })).status(),
    ).toBe(403);
  });

  test("lists staff, exceptions and devices for an administrator", async ({ request }) => {
    const response = await request.get("/api/users", { headers: ADMIN });
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toContain("no-store");
    const body = await response.json();
    expect(Array.isArray(body.profiles) && body.profiles.length > 0).toBe(true);
    expect(Array.isArray(body.grants)).toBe(true);
    expect(Array.isArray(body.devices)).toBe(true);
  });

  // The guard the console's form has, through the phone's route.
  test("an administrator cannot demote themselves from the phone either", async ({ request }) => {
    const profileId = await adminProfileId(request);
    const response = await request.post("/api/users", {
      headers: ADMIN,
      data: {
        action: "role",
        profileId,
        role: "field_personnel",
        reason: "Testing the self-demotion guard.",
      },
    });
    expect(response.status()).toBe(422);
    expect((await response.json()).message).toMatch(/cannot demote yourself/i);
  });

  test("creating an account returns its one-time password once", async ({ request }, testInfo) => {
    const response = await request.post("/api/users", {
      headers: ADMIN,
      data: {
        action: "create",
        email: `phone-${label(testInfo)}@example.test`,
        displayName: "Phone Created",
        role: "field_personnel",
        reason: "New field officer for the north barangays.",
      },
    });
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toContain("no-store");
    const body = await response.json();
    expect(body.status).toBe("success");
    expect(body.oneTimeSecret?.value).toBeTruthy();
  });

  test("an action with a missing reason is refused field by field", async ({ request }) => {
    const profileId = await adminProfileId(request);
    const response = await request.post("/api/users", {
      headers: ADMIN,
      data: { action: "reset", profileId, reason: "" },
    });
    expect(response.status()).toBe(400);
    expect((await response.json()).fieldErrors.reason).toBeTruthy();
  });
});

test.describe("GET /api/audit", () => {
  test("is view_audit_log only", async ({ request }) => {
    expect((await request.get("/api/audit")).status()).toBe(401);
    expect((await request.get("/api/audit", { headers: FIELD })).status()).toBe(403);
  });

  test("returns entries and scans for an administrator", async ({ request }) => {
    const response = await request.get("/api/audit", { headers: ADMIN });
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(Array.isArray(body.events)).toBe(true);
    expect(Array.isArray(body.scans)).toBe(true);
    expect(body.events.length).toBeLessThanOrEqual(100);
    expect(body.scans.length).toBeLessThanOrEqual(50);
  });
});

test("the summary carries the dashboard's five recent scans, and nothing personal", async ({
  request,
}) => {
  const body = await (await request.get("/api/summary", { headers: FIELD })).json();
  expect(Array.isArray(body.recentScans)).toBe(true);
  expect(body.recentScans.length).toBeLessThanOrEqual(5);
  for (const scan of body.recentScans) {
    expect(Object.keys(scan).sort()).toEqual(["id", "occurredAt", "result", "source"]);
  }
});

test("a household's own record is not reported as its own duplicate", async ({
  request,
}, testInfo) => {
  const last = `Self${label(testInfo)}`;
  const created = await request.post("/api/sync", {
    headers: STAFF,
    data: {
      operations: [
        {
          clientOperationId: crypto.randomUUID(),
          entity: "owner_draft",
          capturedAt: 1_756_000_000_000,
          payload: {
            firstName: "Only",
            middleName: "",
            lastName: last,
            contactNumber: "",
            email: "",
            addressLine: "",
            barangayId: "",
          },
        },
      ],
    },
  });
  const ownerId = (await created.json()).outcomes[0].entityId as string;

  const without = await (
    await request.get(`/api/owners/similar?first=Only&last=${last}`, { headers: STAFF })
  ).json();
  expect(without.rows.some((r: { id: string }) => r.id === ownerId)).toBe(true);

  const excluded = await (
    await request.get(`/api/owners/similar?first=Only&last=${last}&exclude=${ownerId}`, {
      headers: STAFF,
    })
  ).json();
  expect(excluded.rows.some((r: { id: string }) => r.id === ownerId)).toBe(false);
});
