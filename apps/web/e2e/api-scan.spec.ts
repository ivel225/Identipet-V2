import { test, expect } from "@playwright/test";

/**
 * The HTTP endpoint the Expo app uses.
 *
 * These run through Playwright's `request` fixture, which carries no browser
 * cookies, so the dev role header is the only credential — exactly how the
 * mobile client calls it.
 */

const PATH = "/api/scan/resolve";
const KNOWN = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
const REPLACED = "11223344556677889900aabbccddeeff";
const ROLE_HEADER = "x-identipet-dev-role";

// Seeded owner contact for Bantay. Must never appear in a field-personnel body.
const OWNER_PHONE = "+63 917 555 0101";

test.describe("POST /api/scan/resolve", () => {
  test("resolves a known tag for veterinary staff, including owner contact", async ({
    request,
  }) => {
    const response = await request.post(PATH, {
      headers: { [ROLE_HEADER]: "veterinary_staff" },
      data: { payload: KNOWN },
    });

    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toContain("no-store");

    const body = await response.json();
    expect(body.result).toBe("known");
    expect(body.pet.name).toBe("Bantay");
    expect(body.pet.owner).not.toBeNull();
    expect(body.pet.owner.contactNumber).toBe(OWNER_PHONE);
  });

  test("omits owner contact from the RESPONSE BODY for field personnel", async ({ request }) => {
    const response = await request.post(PATH, {
      headers: { [ROLE_HEADER]: "field_personnel" },
      data: { payload: KNOWN },
    });

    expect(response.status()).toBe(200);

    const raw = await response.text();
    const body = JSON.parse(raw);

    expect(body.result).toBe("known");
    expect(body.pet.name).toBe("Bantay");
    expect(body.pet.owner).toBeNull();

    // The guarantee that matters: the contact number is not transmitted at
    // all. A client bug cannot leak what was never sent.
    expect(raw).not.toContain(OWNER_PHONE);
    expect(raw).not.toContain("555 0101");
  });

  test("accepts a bare token or a full payload identically", async ({ request }) => {
    const bare = await request.post(PATH, {
      headers: { [ROLE_HEADER]: "administrator" },
      data: { payload: KNOWN },
    });
    const full = await request.post(PATH, {
      headers: { [ROLE_HEADER]: "administrator" },
      data: { payload: `identipet:v1:${KNOWN}` },
    });

    expect((await bare.json()).pet.petId).toBe((await full.json()).pet.petId);
  });

  test("reports an unknown tag without leaking a hint", async ({ request }) => {
    const response = await request.post(PATH, {
      headers: { [ROLE_HEADER]: "administrator" },
      data: { payload: "00000000000000000000000000000000" },
    });

    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body.result).toBe("unknown");
    // No pet, no near match, no explanation of why.
    expect(body.pet).toBeUndefined();
  });

  test("reports a replaced tag as inactive", async ({ request }) => {
    const response = await request.post(PATH, {
      headers: { [ROLE_HEADER]: "administrator" },
      data: { payload: REPLACED },
    });

    const body = await response.json();
    expect(body.result).toBe("inactive");
    expect(body.detail).toContain("replaced");
  });

  test("reports a malformed payload with a reason", async ({ request }) => {
    const response = await request.post(PATH, {
      headers: { [ROLE_HEADER]: "administrator" },
      data: { payload: "not-a-tag" },
    });

    const body = await response.json();
    expect(body.result).toBe("malformed");
    expect(typeof body.detail).toBe("string");
  });

  test("refuses a request with no credential at all", async ({ request }) => {
    const response = await request.post(PATH, { data: { payload: KNOWN } });
    expect(response.status()).toBe(401);
  });

  test("refuses an unrecognised role rather than defaulting to a permissive one", async ({
    request,
  }) => {
    const response = await request.post(PATH, {
      headers: { [ROLE_HEADER]: "superuser" },
      data: { payload: KNOWN },
    });
    expect(response.status()).toBe(401);
  });

  test("rejects a malformed body", async ({ request }) => {
    const missing = await request.post(PATH, {
      headers: { [ROLE_HEADER]: "administrator" },
      data: {},
    });
    expect(missing.status()).toBe(400);

    const wrongType = await request.post(PATH, {
      headers: { [ROLE_HEADER]: "administrator" },
      data: { payload: 12345 },
    });
    expect(wrongType.status()).toBe(400);
  });

  test("rejects an oversized payload instead of parsing it", async ({ request }) => {
    const response = await request.post(PATH, {
      headers: { [ROLE_HEADER]: "administrator" },
      data: { payload: "x".repeat(5000) },
    });
    expect(response.status()).toBe(400);
  });

  test("does not accept GET", async ({ request }) => {
    const response = await request.get(PATH);
    expect(response.status()).toBe(405);
  });
});
