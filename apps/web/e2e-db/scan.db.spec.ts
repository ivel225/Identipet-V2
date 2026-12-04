import { createHash, randomUUID } from "node:crypto";
import { test, expect } from "@playwright/test";
import { SEEDED_TAG, statePath } from "./support/accounts";
import { createPet, uniqueName } from "./support/records";

for (const role of ["field_personnel", "veterinary_staff"] as const) {
  test.describe(`deferred identification as ${role}`, () => {
    test.use({ storageState: statePath(role) });

    test("projects the stored identification exactly like online resolution", async ({
      request,
    }) => {
      const operation = {
        clientOperationId: randomUUID(),
        entity: "scan_event",
        capturedAt: Date.now(),
        payload: {
          method: "nfc",
          outcome: "unresolved_offline",
          tokenDigest: createHash("sha256").update(SEEDED_TAG).digest("hex"),
        },
      };
      const sync = () => request.post("/api/sync", { data: { operations: [operation] } });
      const first = await sync();
      expect(first.status()).toBe(200);
      const {
        outcomes: [applied],
      } = await first.json();
      expect(applied).toMatchObject({ status: "applied", identification: { result: "known" } });
      expect(applied.identification.pet.name).toBe("Bantay");
      if (role === "field_personnel") {
        expect(applied.identification.pet.owner).toBeNull();
      } else {
        expect(applied.identification.pet.owner).toMatchObject({
          fullName: expect.stringContaining("Carmela"),
          contactNumber: expect.any(String),
        });
      }

      const duplicate = await sync();
      expect(await duplicate.json()).toEqual({ outcomes: [{ ...applied, status: "duplicate" }] });
      const lookup = await request.post("/api/sync/receipts", {
        data: { clientOperationIds: [operation.clientOperationId] },
      });
      expect(await lookup.json()).toMatchObject({
        receipts: [
          { status: "applied", entityId: applied.entityId, identification: applied.identification },
        ],
      });
      const live = await request.post("/api/scan/resolve", { data: { payload: SEEDED_TAG } });
      expect(await live.json()).toMatchObject(applied.identification);
    });
  });
}

/**
 * Tag resolution, against PostgreSQL.
 *
 * Two of the defects this project found by hand live in this file's territory,
 * and both were invisible to the 587-test fixtures suite:
 *
 *   1. The seeded test tag was hashed with the WRONG INPUT. `hashTagToken`
 *      digests the bare token; `seed.sql` digested the whole
 *      `identipet:v1:`-prefixed payload. Every policy, column and RPC
 *      signature was correct and the documented test code still came back
 *      "not recognised". Nothing on fixtures could notice: its tags are
 *      objects in memory, not rows produced by that seed.
 *
 *   2. A tag scanned between being issued and being verified — the ordinary
 *      state of every tag between those two steps — reported "This tag was
 *      deactivated", which was simply false.
 *
 * Both are fixed. These are the tests that would have caught them, which is a
 * different thing from tests written after the fact to describe them: each one
 * fails against the pre-fix behaviour.
 */

test.describe("scanning as veterinary staff", () => {
  test.use({ storageState: statePath("veterinary_staff") });

  test("the seeded test code resolves to the animal the seed says it belongs to", async ({
    page,
  }) => {
    await page.goto("/scan");

    await page.getByLabel("Tag ID", { exact: true }).fill(SEEDED_TAG);
    await page.getByRole("button", { name: /look up|resolve|scan/i }).click();

    /*
      The assertion that catches a seed hashed with the wrong input. It cannot
      be "the scan returned something" — an unrecognised tag returns something
      too, and confidently.
    */
    await expect(page.getByText("Bantay")).toBeVisible();
    await expect(page.getByText(/not recognised|unknown/i)).toHaveCount(0);
  });

  test("owner contact details are shown to staff who may see them", async ({ page }) => {
    await page.goto("/scan");
    await page.getByLabel("Tag ID", { exact: true }).fill(SEEDED_TAG);
    await page.getByRole("button", { name: /look up|resolve|scan/i }).click();

    await expect(page.getByText("Carmela")).toBeVisible();
  });
});

test.describe("scanning as field personnel", () => {
  test.use({ storageState: statePath("field_personnel") });

  /**
   * The redaction, decided by the server and enforced by policy.
   *
   * The fixtures suite asserts this too, against a TypeScript branch. Here the
   * same question is put to a build where the answer depends on the caller's
   * real JWT, which is the version that has to be true in the pilot.
   */
  test("owner contact details are withheld", async ({ page }) => {
    await page.goto("/scan");
    await page.getByLabel("Tag ID", { exact: true }).fill(SEEDED_TAG);
    await page.getByRole("button", { name: /look up|resolve|scan/i }).click();

    await expect(page.getByText("Bantay")).toBeVisible();
    // The animal resolves; the household behind it does not come with it.
    await expect(page.getByText(/not included for your role/i)).toBeVisible();
  });

  test("an unknown code says so, and says nothing else", async ({ page }) => {
    await page.goto("/scan");

    await page.getByLabel("Tag ID", { exact: true }).fill("f".repeat(32));
    await page.getByRole("button", { name: /look up|resolve|scan/i }).click();

    /*
      No near match, no "belongs to someone you may not see", no distinction
      between never-existed and not-yours. One answer.
    */
    // A typed code that matches nothing: "No tag has this ID" (a read tag says "Tag not recognised").
    await expect(page.getByText(/no tag has this id|not recognised/i).first()).toBeVisible();
    await expect(page.getByText("Bantay")).toHaveCount(0);
  });
});

/**
 * The gap between issuing a tag and verifying it.
 *
 * Every tag passes through it: the server mints a token, somebody writes it to
 * a collar, and only a successful scan-back marks it `active`. A tag scanned
 * during that window is `issued` — not revoked, not replaced, and certainly
 * not deactivated.
 *
 * It reported "This tag was deactivated" anyway, because the resolver's
 * `inactive` branch distinguished `replaced` from everything else and let
 * `issued` fall through to the revoked wording. Nobody had deactivated
 * anything; staff simply had not finished. The fixtures suite could not see it
 * — this asserts on a message chosen from a row's real status, and on fixtures
 * that row is an object a test made up.
 */
test.describe("a tag between issued and verified", () => {
  test.use({ storageState: statePath("veterinary_staff") });

  test("says it is not yet verified, not that somebody deactivated it", async ({
    page,
    request,
  }) => {
    /*
      On an animal registered by this test, not a seeded one.

      It used to name Bruno, "who has no live tag in the seed" — true on the
      first run after `supabase db reset` and false on every run after that,
      because nothing here cleans up. The second run got `409 This pet already
      has a live tag` and the assertion below never ran. A subject created here
      cannot have been tagged before, whatever earlier runs did.

      Issued through the API rather than the UI because this test is about what
      a scan SAYS; driving the tag section would make it also a test of that
      screen's buttons.
    */
    const petId = await createPet(page, uniqueName("Unverified"));
    const issued = await request.post("/api/tags/issue", { data: { petId } });
    // 201: the endpoint creates a tag, and says so.
    expect(issued.status(), await issued.text()).toBe(201);

    const { payload } = (await issued.json()) as { payload: string };
    // The payload is the full `identipet:v1:<token>`; the form accepts either.
    expect(payload).toMatch(/^identipet:v1:[0-9a-f]{32}$/);

    await page.goto("/scan");
    await page.getByLabel("Tag ID", { exact: true }).fill(payload);
    await page.getByRole("button", { name: /look up|resolve|scan/i }).click();

    await expect(page.getByText(/issued but not yet verified/i)).toBeVisible();
    await expect(page.getByText(/deactivated/i)).toHaveCount(0);
  });
});
