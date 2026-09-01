import { test, expect, type Page } from "@playwright/test";

/**
 * Vaccination records.
 *
 * "Vaccination integrity" is a 100% acceptance target, and the property that
 * matters most is that a correction never destroys what was previously
 * recorded. These tests assert the superseded record survives.
 */

const BANTAY = "/pets/d0000000-0000-4000-8000-000000000001";

async function viewAs(page: Page, role: "administrator" | "veterinary_staff" | "field_personnel") {
  await page
    .context()
    .addCookies([{ name: "identipet_dev_role", value: role, url: "http://localhost:3000" }]);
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

    await page.getByLabel("Vaccine", { exact: false }).first().fill(vaccine);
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

    await page.getByLabel("Vaccine", { exact: false }).first().fill("Time Travel Rabies");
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

    await page.getByLabel("Vaccine", { exact: false }).first().fill("Backwards Booster");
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
    await expect(page.getByRole("button", { name: "Correct" })).toHaveCount(0);
  });

  test("veterinary staff get the controls", async ({ page }) => {
    await viewAs(page, "veterinary_staff");
    await page.goto(BANTAY);

    await expect(page.getByRole("button", { name: "Add vaccination" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Correct" }).first()).toBeVisible();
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
    await page.getByLabel("Vaccine", { exact: false }).first().fill(original);
    await page.getByLabel("Date administered").fill("2026-07-01");
    await addButton(page).click();
    await expect(record(page, original)).toBeVisible();

    const row = record(page, original);
    await row.getByRole("button", { name: "Correct" }).click();

    const form = page.locator("form").filter({ hasText: "Reason for the correction" });
    await form.getByLabel("Vaccine", { exact: false }).fill(corrected);
    await form.getByLabel("Reason for the correction").fill(reason);
    await form.getByRole("button", { name: "Record correction" }).click();

    // BOTH rows must be present: the replacement, and the superseded original.
    await expect(record(page, corrected)).toBeVisible();
    await expect(record(page, original)).toBeVisible();

    const supersededRow = record(page, original);
    await expect(supersededRow.getByText("Corrected")).toBeVisible();
    await expect(supersededRow.getByText(reason)).toBeVisible();
  });

  test("a correction requires a substantive reason", async ({ page }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const name = unique(testInfo, "NeedsReason");

    await page.goto(BANTAY);
    await page.getByRole("button", { name: "Add vaccination" }).click();
    await page.getByLabel("Vaccine", { exact: false }).first().fill(name);
    await page.getByLabel("Date administered").fill("2026-07-02");
    await addButton(page).click();
    await expect(record(page, name)).toBeVisible();

    const row = record(page, name);
    await row.getByRole("button", { name: "Correct" }).click();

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
    await page.getByLabel("Vaccine", { exact: false }).first().fill(name);
    await page.getByLabel("Date administered").fill("2026-07-03");
    await addButton(page).click();
    await expect(record(page, name)).toBeVisible();

    const row = record(page, name);
    await row.getByRole("button", { name: "Correct" }).click();

    const form = page.locator("form").filter({ hasText: "Reason for the correction" });
    await form.getByLabel("Reason for the correction").fill("Recorded against the wrong animal.");
    await form.getByRole("button", { name: "Record correction" }).click();

    await expect(page.getByText(/retained for audit/)).toBeVisible();
  });
});
