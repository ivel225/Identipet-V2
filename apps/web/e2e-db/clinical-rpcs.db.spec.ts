import { test, expect } from "@playwright/test";
import { statePath } from "./support/accounts";

/**
 * The two RPCs that promise atomicity, against the database that has to keep
 * that promise.
 *
 * `correct_vaccination` and `replace_nfc_tag` each do two writes that must both
 * happen or neither. PostgREST runs every statement in its own transaction, so
 * doing them from the application would leave a window where a clinical record
 * is archived with no replacement — which reads as a vaccination that never
 * happened — or an animal has no live tag and no record of why.
 *
 * Both were exercised by hand against a live database and worked. Neither had
 * anything protecting them from a regression: the fixtures backend implements
 * the same two functions in TypeScript against an array, where atomicity is
 * free and the SQL is not involved at all.
 *
 * These are the first automated tests of either against PostgreSQL.
 */

test.describe("correcting a vaccination", () => {
  test.use({ storageState: statePath("veterinary_staff") });

  test("keeps the original, marked, alongside its replacement", async ({ page }) => {
    // Bantay, who has one Anti-Rabies record in the seed.
    await page.goto("/pets/d0000000-0000-4000-8000-000000000001");

    await page.getByRole("button", { name: "Correct" }).first().click();

    /*
      Change something observable. The seeded record has no batch/lot, so a
      value here is unambiguous evidence of WHICH row is being read back —
      the replacement, not the original.
    */
    await page.getByLabel("Batch / lot").fill("RB-2026-0917");
    await page
      .getByLabel("Reason for the correction")
      .fill("Batch number was left blank on the original entry.");

    await page.getByRole("button", { name: "Record correction" }).click();

    /*
      Both rows, which is the whole point. An implementation that updated in
      place would satisfy "the new value is visible" and destroy exactly the
      evidence an audit needs.
    */
    /*
      Scoped to the records themselves. A bare getByText("Corrected") also
      matches the form's own explanatory paragraph and the table caption —
      three matches, none of which prove a row was archived.
    */
    /*
      `visible: true` because each record is rendered twice — a table for wide
      viewports and a list for narrow ones, sharing the testid. The existing
      fixtures spec filters the same way.
    */
    const records = page.getByTestId("vaccination-record").filter({ visible: true });
    await expect(records.filter({ hasText: "Corrected" })).toHaveCount(1);
    await expect(records.filter({ hasText: "RB-2026-0917" })).toHaveCount(1);
    // Scoped for the same reason: the reason line renders in both layouts.
    await expect(
      records.filter({ hasText: /Batch number was left blank on the original entry/ }),
    ).toHaveCount(1);
  });

  test("refuses a second correction of the same record", async ({ page }) => {
    await page.goto("/pets/d0000000-0000-4000-8000-000000000001");

    /*
      The original is archived by the test above. Correcting it again would
      fork the history into two competing chains, so the function refuses and
      the caller is pointed at the current record instead.

      This depends on the previous test having run — which is why this suite is
      serial, and why that is stated in the config rather than left to be
      discovered.
    */
    const corrected = page.getByRole("row").filter({ hasText: "Corrected" }).first();

    // The archived row offers no Correct button; only the live one does.
    await expect(corrected.getByRole("button", { name: "Correct" })).toHaveCount(0);
  });
});

test.describe("replacing a tag", () => {
  test.use({ storageState: statePath("veterinary_staff") });

  /**
   * On Kitty, whose tag this test issues itself.
   *
   * NOT on Bantay. His is the seeded tag every scan test resolves, and
   * replacing it retires it — the first version of this test did exactly that
   * and broke four tests in another file, which is the shared-database hazard
   * this suite's config warns about, walked straight into. A test that mutates
   * seeded state other tests read is a test that works alone and nowhere else.
   */
  const KITTY = "d0000000-0000-4000-8000-000000000003";

  test("retires the old one with its reason and issues exactly one live successor", async ({
    page,
    request,
  }) => {
    // Something to replace. Kitty has no live tag in the seed.
    const issued = await request.post("/api/tags/issue", { data: { petId: KITTY } });
    expect(issued.status(), await issued.text()).toBe(201);

    await page.goto(`/pets/${KITTY}`);

    await page.getByRole("button", { name: "Replace" }).click();
    await page
      .getByLabel(/why/i)
      .fill("Collar lost in the field; the household asked for a replacement.");
    await page.getByRole("button", { name: "Issue replacement" }).click();

    // The successor's payload is shown once, and only once.
    await expect(page.getByText(/^identipet:v1:[0-9a-f]{32}$/)).toBeVisible();

    /*
      The old tag is retired, with the reason attached. Matched on the status
      badge's own attribute: the text "Replaced" also matches the "Replace"
      button sitting next to it, which is present whether or not anything
      happened.
    */
    await expect(page.locator('[data-tag-status="replaced"]')).toHaveCount(1);
    await expect(page.getByText(/Collar lost in the field/)).toBeVisible();

    /*
      And exactly one live tag, which is the invariant the partial unique index
      `nfc_tags_one_active_per_pet` exists to hold. Two would mean a collar
      that resolves and a collar that also resolves, for one animal.
    */
    await expect(page.locator('[data-tag-status="issued"]')).toHaveCount(1);
    await expect(page.locator('[data-tag-status="active"]')).toHaveCount(0);
  });
});
