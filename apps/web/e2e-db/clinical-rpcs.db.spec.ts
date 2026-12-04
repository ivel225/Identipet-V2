import { test, expect } from "@playwright/test";
import { statePath } from "./support/accounts";
import { createPet, uniqueName } from "./support/records";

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

/**
 * The animal the correction pair works on, created by the first test.
 *
 * The pair used to work on Bantay, who "has one Anti-Rabies record in the
 * seed" — true once, and false from the second run onwards, because nothing
 * in this suite cleans up. By then his history holds a correction already, so
 * `toHaveCount(1)` counted two and the batch number the test writes was
 * already on the page before it wrote it. A fresh animal has exactly the
 * history these two tests give it.
 */
let correctionSubject: string | null = null;

test.describe("correcting a vaccination", () => {
  test.use({ storageState: statePath("veterinary_staff") });

  test("keeps the original, marked, alongside its replacement", async ({ page }) => {
    const petId = await createPet(page, uniqueName("Vaccinated"));
    correctionSubject = petId;

    /*
      One record to correct, added through the ordinary form. The vaccine is
      whichever the catalog offers first for a dog — which one it is does not
      matter here, and naming one would be a second place to keep in step with
      the vaccine catalog migration.
    */
    await page.getByRole("button", { name: "Add vaccination" }).click();
    await page.getByRole("combobox", { name: "Vaccine" }).selectOption({ index: 1 });
    await page.getByLabel("Date administered").fill("2026-08-01");
    await page.locator("form").getByRole("button", { name: "Add vaccination" }).click();

    await expect(page.getByTestId("vaccination-record").filter({ visible: true })).toHaveCount(1);

    await page
      .getByRole("button", { name: /^View / })
      .first()
      .click();
    await page.getByRole("dialog").getByRole("button", { name: "Correct this record" }).click();

    /*
      Change something observable. The record has no batch/lot, so a value here
      is unambiguous evidence of WHICH row is being read back — the
      replacement, not the original. Unique per run as well, so a stray match
      from another run's residue cannot satisfy it.
    */
    const batch = `RB-${Date.now()}`;
    await page.getByLabel("Batch / lot").fill(batch);
    await page
      .getByLabel("Reason for the correction")
      .fill("Batch number was left blank on the original entry.");

    await page.getByRole("button", { name: "Record correction" }).click();

    /*
      Both rows, which is the whole point. An implementation that updated in
      place would satisfy "the new value is visible" and destroy exactly the
      evidence an audit needs.

      Scoped to the records themselves: a bare getByText("Corrected") also
      matches the form's own explanatory paragraph and the table caption, none
      of which prove a row was archived. And `visible: true` because each
      record renders twice — a table for wide viewports and a list for narrow
      ones, sharing the testid — which is how the fixtures spec filters too.
    */
    const records = page.getByTestId("vaccination-record").filter({ visible: true });
    await expect(records).toHaveCount(2);
    await expect(records.filter({ hasText: "Corrected" })).toHaveCount(1);
    await expect(records.filter({ hasText: batch })).toHaveCount(1);
    await expect(
      records.filter({ hasText: /Batch number was left blank on the original entry/ }),
    ).toHaveCount(1);
  });

  test("refuses a second correction of the same record", async ({ page }) => {
    test.skip(correctionSubject === null, "the record this reads was never corrected");
    await page.goto(`/pets/${correctionSubject}`);

    /*
      The original is archived by the test above. Correcting it again would
      fork the history into two competing chains, so the function refuses and
      the caller is pointed at the current record instead.

      This depends on the previous test having run — which is why this suite is
      serial, and why that is stated in the config rather than left to be
      discovered.
    */
    const corrected = page.getByRole("row").filter({ hasText: "Corrected" }).first();

    await corrected.getByRole("button", { name: /^View / }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(
      page.getByRole("dialog").getByRole("button", { name: "Correct this record" }),
    ).toHaveCount(0);
  });
});

test.describe("replacing a tag", () => {
  test.use({ storageState: statePath("veterinary_staff") });

  /**
   * On an animal this test registers, and on no seeded one at all.
   *
   * NOT on Bantay: his is the seeded tag every scan test resolves, and
   * replacing it retires it — the first version of this test did exactly that
   * and broke four tests in another file, which is the shared-database hazard
   * this suite's config warns about, walked straight into.
   *
   * Nor on Kitty, which is where it went next. "Kitty has no live tag in the
   * seed" is true on the first run after `supabase db reset` and false ever
   * afterwards, because nothing here cleans up — the second run was refused
   * with `409 This pet already has a live tag`, and the counted assertions
   * below would have been wrong even if it had not been: after one run there
   * is already a replaced tag on the animal, so `toHaveCount(1)` becomes two.
   * Neither problem exists for a subject that did not exist a minute ago.
   */
  test("retires the old one with its reason and links exactly one successor from storage", async ({
    page,
    request,
  }) => {
    const petId = await createPet(page, uniqueName("Replaceable"));

    // Something to replace.
    const issued = await request.post("/api/tags/issue", { data: { petId } });
    expect(issued.status(), await issued.text()).toBe(201);

    /*
      And something to replace it WITH. Collars come from Tag Storage, so the
      successor is a real stock tag: read blank, written, and read back through
      the scan screen, against a stand-in for Web NFC that remembers what was
      written. Only the chip is simulated — the tag, its ID and its
      confirmation all go through PostgreSQL.
    */
    await page.addInitScript(() => {
      const KEY = "e2e-db-fake-tag";
      class FakeNDEFReader {
        private handlers: Record<string, ((event: unknown) => void)[]> = {};
        addEventListener(type: string, handler: (event: unknown) => void) {
          (this.handlers[type] ??= []).push(handler);
        }
        removeEventListener(type: string, handler: (event: unknown) => void) {
          this.handlers[type] = (this.handlers[type] ?? []).filter((item) => item !== handler);
        }
        async write(message: { records: { data: string }[] }) {
          const payload = message.records[0]!.data;
          localStorage.setItem(KEY, payload);
          // The chip is still on the reader, so the read-back sees what was written.
          const records = [
            { recordType: "text", encoding: "utf-8", data: new TextEncoder().encode(payload) },
          ];
          setTimeout(() => {
            for (const handler of this.handlers.reading ?? []) handler({ message: { records } });
          }, 0);
        }
        async scan() {
          const stored = localStorage.getItem(KEY);
          setTimeout(() => {
            const records = stored
              ? [{ recordType: "text", encoding: "utf-8", data: new TextEncoder().encode(stored) }]
              : [];
            for (const handler of this.handlers.reading ?? []) handler({ message: { records } });
          }, 50);
        }
      }
      (window as unknown as { NDEFReader: unknown }).NDEFReader = FakeNDEFReader;
    });

    // One button numbers the blank, writes it and reads it back (Tag Storage).
    await page.goto("/tags");
    await page.getByRole("button", { name: "Write new tag" }).click();
    const idText = page.getByTestId("stock-tag-id");
    await expect(idText).toHaveText(/^CDO-\d{6}$/);
    const stockId = (await idText.textContent())!.trim();
    await expect(page.getByText(`Ready: ${stockId} is active and ready to link.`)).toBeVisible();

    await page.goto(`/pets/${petId}`);

    await page.getByRole("button", { name: "Replace" }).click();
    await page.getByLabel("Replacement tag from storage").fill(stockId);
    await page
      .getByLabel(/why/i)
      .fill("Collar lost in the field; the household asked for a replacement.");
    await page.getByRole("button", { name: "Replace tag" }).click();

    await expect(page.getByText(`Tag replaced with ${stockId}.`)).toBeVisible();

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
    await expect(page.locator('[data-tag-status="active"]')).toHaveCount(1);
    await expect(page.locator('[data-tag-status="issued"]')).toHaveCount(0);
  });
});
