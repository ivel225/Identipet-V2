import { test, expect } from "@playwright/test";
import { SEEDED_TAG, statePath } from "./support/accounts";

/**
 * The worst defect this project has found, and the test that catches it.
 *
 * **Field personnel could never capture a location for a VERIFIED household,
 * however validly they had scanned it.**
 *
 * The rule the feature runs on is `can_view_exact_location`: true if the
 * caller holds the capability outright, or has scanned one of that household's
 * pets recently. `location.ts` states it in as many words — "Capturing is a
 * field task, so Field Personnel may do it — but only for a household they are
 * currently working with".
 *
 * The database had never implemented it. Both write paths ran their UPDATE as
 * SECURITY INVOKER against `owners_update`, a policy written for amending a
 * record generally — gated on `edit_verified_records`, or the row still being
 * draft or pending — with no branch for the scan-based entitlement at all. The
 * application check mirrored a rule the table policy did not have. The mirror
 * said yes; the database said no, silently, as "That household could not be
 * updated."
 *
 * ## Why nothing caught it
 *
 * An administrator or veterinary-staff probe cannot: both hold
 * `edit_verified_records`, which satisfies `owners_update` on its own and masks
 * the missing branch completely. Only field personnel + a valid scan + a
 * verified household reaches it, and no probe was shaped that way. Every one of
 * the 587 fixtures tests passed throughout, because the fixture store writes a
 * Map entry with no authorization layer to disagree with.
 *
 * ## What this exercises
 *
 * The whole HTTP path, not just the SQL: `POST /api/sync` with a
 * `household_location` operation, which is how a phone actually delivers one.
 * The SQL suite has a probe for the function (`sync-and-bulk.sql`); this is the
 * route, the contract validation, and the entitlement flag reaching it.
 */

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

test.describe("capturing a household location as field personnel", () => {
  test.use({ storageState: statePath("field_personnel") });

  test("is allowed for a verified household they have just scanned", async ({ page, request }) => {
    /*
      The scan is what earns the entitlement, and it has to be a real one: the
      row `can_view_exact_location` reads is written by the resolver itself, in
      the same breath as deciding the outcome, precisely so that nothing a
      device can reach may assert it.
    */
    await page.goto("/scan");
    await page.getByLabel(/tag code/i).fill(SEEDED_TAG);
    await page.getByRole("button", { name: /look up|resolve|scan/i }).click();
    await expect(page.getByText("Bantay")).toBeVisible();

    const response = await request.post("/api/sync", {
      data: { operations: [locationOperation(VERIFIED_HOUSEHOLD, crypto.randomUUID())] },
    });

    expect(response.status(), await response.text()).toBe(200);

    const body = (await response.json()) as {
      outcomes: { status: string; reason?: string }[];
    };

    /*
      `applied`, and asserted on the OPERATION rather than the HTTP status.
      The endpoint answers 200 for a batch it processed even when every
      operation in it was rejected — which is correct, and is exactly how this
      defect stayed quiet.
    */
    expect(body.outcomes[0]?.status, JSON.stringify(body.outcomes[0])).toBe("applied");
  });

  test("is refused for a household they have not scanned", async ({ request }) => {
    const response = await request.post("/api/sync", {
      data: { operations: [locationOperation(UNSCANNED_HOUSEHOLD, crypto.randomUUID())] },
    });

    expect(response.status()).toBe(200);

    const body = (await response.json()) as {
      outcomes: { status: string; reason?: string }[];
    };

    /*
      The positive control for the test above. Without this, a fix that simply
      stopped checking the entitlement would pass — and the whole point of the
      entitlement is that it sometimes says no.
    */
    expect(body.outcomes[0]?.status, JSON.stringify(body.outcomes[0])).toBe("rejected");
  });
});
