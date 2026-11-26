import { test, expect } from "@playwright/test";
import { SEEDED_TAG, statePath } from "./support/accounts";

/** Carmela Aquino — `registration_status: 'verified'` in the seed. */
const VERIFIED_HOUSEHOLD = "c0000000-0000-4000-8000-000000000001";

/** Teodoro Bautista, whose animals these tests never scan. */
const UNSCANNED_HOUSEHOLD = "c0000000-0000-4000-8000-000000000003";

function locationOperation(ownerId: string, clientOperationId: string) {
  return {
    clientOperationId,
    entity: "household_location" as const,
    capturedAt: Date.now(),
    ownerId,
    payload: {
      longitude: 124.6472,
      latitude: 8.4822,
      accuracyM: 12,
      source: "device_gps" as const,
      consentGiven: true as const,
    },
  };
}

test.describe("field personnel household location access", () => {
  test.use({ storageState: statePath("field_personnel") });

  test("reads exact coordinates without a scan", async ({ request }) => {
    const response = await request.get("/api/owners/" + UNSCANNED_HOUSEHOLD + "/location");
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({ longitude: 124.633114, latitude: 8.450535 });
  });

  test("refuses to change the point even after a valid scan", async ({ request }) => {
    const scan = await request.post("/api/scan/resolve", { data: { payload: SEEDED_TAG } });
    expect(await scan.json()).toMatchObject({ result: "known" });

    const response = await request.post("/api/sync", {
      data: { operations: [locationOperation(VERIFIED_HOUSEHOLD, crypto.randomUUID())] },
    });

    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({
      outcomes: [
        {
          status: "rejected",
          reasonCode: "forbidden",
          reason: "You do not have permission to change household locations.",
        },
      ],
    });
  });
});
