import { test, expect, type Locator, type Page } from "@playwright/test";
import { OTHER_VACCINE } from "@identipet/domain";
import { APP_ORIGIN } from "./support/origins";

/**
 * Pick a vaccine that is not in the catalog.
 *
 * The Vaccine field is a species-filtered select now. Anything outside the
 * catalog goes through the "Other" escape hatch, which reveals a free-text
 * input — clinics must be able to record what was actually administered
 * rather than the nearest listed option.
 */
async function fillOtherVaccine(scope: Page | Locator, name: string) {
  // By role, not by label. getByLabel matches the LABEL's text, which is
  // "Vaccine *" — the required asterisk is aria-hidden, so it is absent from
  // the accessible name but present in the label text. An exact getByLabel
  // therefore matches nothing, and a loose one also matches "Vaccine name".
  await scope.getByRole("combobox", { name: "Vaccine" }).selectOption(OTHER_VACCINE);
  await scope.getByRole("textbox", { name: "Vaccine name" }).fill(name);
}

/**
 * Vaccination records.
 *
 * "Vaccination integrity" is a 100% acceptance target, and the property that
 * matters most is that a correction never destroys what was previously
 * recorded. These tests assert the superseded record survives.
 */

const BANTAY = "/pets/d0000000-0000-4000-8000-000000000001";

async function viewAs(page: Page, role: "administrator" | "veterinary_staff" | "field_personnel") {
  await page.context().addCookies([{ name: "identipet_dev_role", value: role, url: APP_ORIGIN }]);
}

/**
 * A label unique to this test AND this run.
 *
 * testId alone is stable across runs, and the dev server's store is in-memory
 * and reused between runs (reuseExistingServer), so records from a previous
 * run survive and make a name match two rows. The random suffix keeps each
 * run's data distinct.
 */
function unique(testInfo: { testId: string }, prefix = "Vax") {
  const run = Math.random().toString(36).slice(2, 8);
  return `${prefix}${testInfo.testId.replace(/[^a-zA-Z0-9]/g, "").slice(-6)}${run}`;
}

/** The submit button inside the add/correct form, not the disclosure toggle. */
function addButton(page: Page) {
  return page.locator("form").getByRole("button", { name: "Add vaccination" });
}

/**
 * One vaccination record, in whichever layout is active.
 *
 * Below the `sm` breakpoint the history renders as cards and the table is
 * display:none, so table roles do not exist. Both presentations carry the same
 * data-testid, which keeps these assertions honest across viewports instead of
 * silently only covering desktop.
 */
function record(page: Page, name: string) {
  // Both layouts exist in the DOM; the inactive one is display:none. Locators
  // match hidden elements, so without the visibility filter this resolves to
  // two nodes and trips strict mode.
  return page.getByTestId("vaccination-record").filter({ hasText: name }).filter({ visible: true });
}

test.describe("recording a vaccination", () => {
  test("veterinary staff can add one and it appears in the history", async ({ page }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const vaccine = unique(testInfo);

    await page.goto(BANTAY);
    await page.getByRole("button", { name: "Add vaccination" }).click();

    await fillOtherVaccine(page, vaccine);
    await page.getByLabel("Date administered").fill("2026-08-01");
    await page.getByLabel("Next due").fill("2027-08-01");
    await page.getByLabel("Batch / lot").fill("LOT-TEST-1");
    await addButton(page).click();

    await expect(record(page, vaccine)).toBeVisible();
  });

  test("refuses a future administration date", async ({ page }) => {
    await viewAs(page, "veterinary_staff");
    await page.goto(BANTAY);
    await page.getByRole("button", { name: "Add vaccination" }).click();

    await fillOtherVaccine(page, "Time Travel Rabies");
    await page.getByLabel("Date administered").fill("2099-01-01");
    await addButton(page).click();

    // You cannot record something that has not happened.
    await expect(
      page.getByText("Date administered must be a real date that is not in the future"),
    ).toBeVisible();
  });

  test("refuses a booster due before the dose was given", async ({ page }) => {
    await viewAs(page, "veterinary_staff");
    await page.goto(BANTAY);
    await page.getByRole("button", { name: "Add vaccination" }).click();

    await fillOtherVaccine(page, "Backwards Booster");
    await page.getByLabel("Date administered").fill("2026-08-01");
    await page.getByLabel("Next due").fill("2026-01-01");
    await addButton(page).click();

    await expect(
      page.getByText("The next dose cannot be due before the dose was given"),
    ).toBeVisible();
  });
});

test.describe("permissions", () => {
  test("field personnel get view-only and no controls", async ({ page }) => {
    await viewAs(page, "field_personnel");
    await page.goto(BANTAY);

    await expect(page.getByText("View only")).toBeVisible();
    await expect(page.getByRole("button", { name: "Add vaccination" })).toHaveCount(0);
    await page
      .getByRole("button", { name: /^View / })
      .first()
      .click();
    const details = page.getByRole("dialog", { name: "Vaccination record" });
    for (const label of [
      "Dose",
      "Manufacturer",
      "Batch / lot",
      "Administered by",
      "Facility",
      "Notes",
    ]) {
      await expect(details.getByText(label, { exact: true })).toBeVisible();
    }
    await expect(details.getByRole("button", { name: "Correct this record" })).toHaveCount(0);
  });

  test("veterinary staff get the controls", async ({ page }) => {
    await viewAs(page, "veterinary_staff");
    await page.goto(BANTAY);

    await expect(page.getByRole("button", { name: "Add vaccination" })).toBeVisible();
    await page
      .getByRole("button", { name: /^View / })
      .first()
      .click();
    await expect(
      page.getByRole("dialog").getByRole("button", { name: "Correct this record" }),
    ).toBeVisible();
  });
});

test.describe("corrections preserve history", () => {
  test("the original survives, marked, alongside its replacement", async ({ page }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const original = unique(testInfo, "Orig");
    const corrected = unique(testInfo, "Corr");
    const reason = "Batch number was transcribed incorrectly from the vial.";

    await page.goto(BANTAY);
    await page.getByRole("button", { name: "Add vaccination" }).click();
    await fillOtherVaccine(page, original);
    await page.getByLabel("Date administered").fill("2026-07-01");
    await addButton(page).click();
    await expect(record(page, original)).toBeVisible();

    const row = record(page, original);
    await row.getByRole("button", { name: /^View / }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Correct this record" }).click();

    const form = page.locator("form").filter({ hasText: "Reason for the correction" });
    await fillOtherVaccine(form, corrected);
    await form.getByLabel("Reason for the correction").fill(reason);
    await form.getByRole("button", { name: "Record correction" }).click();

    // BOTH rows must be present: the replacement, and the superseded original.
    await expect(record(page, corrected)).toBeVisible();
    await expect(record(page, original)).toBeVisible();

    const supersededRow = record(page, original);
    await expect(supersededRow.getByText("Corrected")).toBeVisible();
    await expect(supersededRow.getByText(reason)).toBeVisible();

    /*
      And the replacement says it IS one.

      This half was missing, and the mutation harness said so: dropping
      `correctedFromId` from the replacement left every assertion above green.
      Without that link the two rows are unrelated — a new entry beside a
      record that was mysteriously archived — and nothing shows that a
      correction happened rather than a record having been quietly retired.
      That difference is the whole of "audited correction rather than
      deletion", which is what the brief asks for.
    */
    await expect(record(page, corrected).getByText("Correction")).toBeVisible();
    await supersededRow.getByRole("button", { name: /^View / }).click();
    const archived = page.getByRole("dialog", { name: "Vaccination record" });
    await expect(archived.getByText("Corrected on")).toBeVisible();
    await expect(archived.getByText(reason)).toBeVisible();
    await expect(archived.getByRole("button", { name: "Correct this record" })).toHaveCount(0);
  });

  test("a correction requires a substantive reason", async ({ page }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const name = unique(testInfo, "NeedsReason");

    await page.goto(BANTAY);
    await page.getByRole("button", { name: "Add vaccination" }).click();
    await fillOtherVaccine(page, name);
    await page.getByLabel("Date administered").fill("2026-07-02");
    await addButton(page).click();
    await expect(record(page, name)).toBeVisible();

    const row = record(page, name);
    await row.getByRole("button", { name: /^View / }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Correct this record" }).click();

    const form = page.locator("form").filter({ hasText: "Reason for the correction" });
    await form.getByLabel("Reason for the correction").fill("oops");
    await form.getByRole("button", { name: "Record correction" }).click();

    // "oops" explains nothing to an auditor.
    await expect(page.getByText("Explain the correction in at least 10 characters")).toBeVisible();
  });

  test("superseded records are excluded from vaccination status", async ({ page }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const name = unique(testInfo, "Standing");

    await page.goto(BANTAY);
    await page.getByRole("button", { name: "Add vaccination" }).click();
    await fillOtherVaccine(page, name);
    await page.getByLabel("Date administered").fill("2026-07-03");
    await addButton(page).click();
    await expect(record(page, name)).toBeVisible();

    const row = record(page, name);
    await row.getByRole("button", { name: /^View / }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Correct this record" }).click();

    const form = page.locator("form").filter({ hasText: "Reason for the correction" });
    await form.getByLabel("Reason for the correction").fill("Recorded against the wrong animal.");
    await form.getByRole("button", { name: "Record correction" }).click();

    await expect(page.getByText(/retained for audit/)).toBeVisible();
  });
});

/**
 * The vaccine catalog.
 *
 * The register has to be able to answer "how many animals are covered against
 * rabies". It cannot, if the same vaccine is recorded as "Anti-Rabies",
 * "anti rabies" and "ARV" in three different rows. The catalog constrains the
 * common case without removing the ability to record something unusual.
 */
test.describe("the vaccine catalog", () => {
  const MUNING = "/pets/d0000000-0000-4000-8000-000000000002"; // a cat

  async function openAddForm(page: Page, petPath: string) {
    await viewAs(page, "veterinary_staff");
    await page.goto(petPath);
    await page.getByRole("button", { name: "Add vaccination" }).click();
    return page.getByRole("combobox", { name: "Vaccine" });
  }

  test("offers only vaccines applicable to the animal's species", async ({ page }) => {
    const dogField = await openAddForm(page, BANTAY);
    const dogOptions = await dogField.locator("option").allInnerTexts();

    expect(dogOptions.join(" | ")).toContain("Anti-Rabies");
    expect(dogOptions.join(" | ")).toContain("DHPPiL");
    // A feline vaccine offered for a dog is a mis-click that produces a record
    // looking perfectly valid forever after.
    expect(dogOptions.join(" | ")).not.toContain("FVRCP");
    expect(dogOptions.join(" | ")).not.toContain("Feline Leukaemia");

    const catField = await openAddForm(page, MUNING);
    const catOptions = (await catField.locator("option").allInnerTexts()).join(" | ");

    expect(catOptions).toContain("Anti-Rabies");
    expect(catOptions).toContain("FVRCP");
    expect(catOptions).not.toContain("DHPPiL");
    expect(catOptions).not.toContain("Bordetella");
  });

  test("proposes the next due date from the routine schedule", async ({ page }) => {
    const field = await openAddForm(page, BANTAY);

    await page.getByLabel("Date administered", { exact: false }).fill("2026-03-01");
    await field.selectOption("rabies");

    // Anti-Rabies is a 365-day booster.
    await expect(page.getByLabel("Next due", { exact: false })).toHaveValue("2027-03-01");
    await expect(page.getByText("Proposed from the routine schedule")).toBeVisible();
  });

  test("a date the clinician typed is never overwritten", async ({ page }) => {
    const field = await openAddForm(page, BANTAY);

    await page.getByLabel("Date administered", { exact: false }).fill("2026-03-01");
    await field.selectOption("rabies");
    await expect(page.getByLabel("Next due", { exact: false })).toHaveValue("2027-03-01");

    // The clinic decided on a different date.
    await page.getByLabel("Next due", { exact: false }).fill("2026-09-01");

    // Changing the vaccine afterwards must not silently discard that decision.
    await field.selectOption("dhppil");
    await expect(page.getByLabel("Next due", { exact: false })).toHaveValue("2026-09-01");

    // Nor must changing the administration date.
    await page.getByLabel("Date administered", { exact: false }).fill("2026-03-05");
    await expect(page.getByLabel("Next due", { exact: false })).toHaveValue("2026-09-01");
  });

  test("a catalog vaccine is stored under its catalog name", async ({ page }) => {
    const field = await openAddForm(page, BANTAY);

    await field.selectOption("rabies");
    await page.getByLabel("Date administered", { exact: false }).fill("2026-05-04");
    await addButton(page).click();

    const record = page
      .getByTestId("vaccination-record")
      .filter({ visible: true })
      .filter({ hasText: "Anti-Rabies" })
      .first();
    await expect(record).toBeVisible();
  });

  test("anything not in the list can still be recorded", async ({ page }) => {
    const field = await openAddForm(page, BANTAY);

    // Refusing this would push staff to pick the nearest listed option, which
    // is worse than an untidy string: it is a wrong clinical record.
    await expect(field.locator("option")).toContainText([/Other/]);

    await fillOtherVaccine(page, "Trial serum, batch from the provincial office");
    await page.getByLabel("Date administered", { exact: false }).fill("2026-05-05");
    await addButton(page).click();

    await expect(
      page
        .getByTestId("vaccination-record")
        .filter({ visible: true })
        .filter({ hasText: "Trial serum" })
        .first(),
    ).toBeVisible();
  });
});
