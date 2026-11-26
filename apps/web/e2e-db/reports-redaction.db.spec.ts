import { test, expect } from "@playwright/test";
import { ACCOUNTS, statePath } from "./support/accounts";

/**
 * Exact coordinates, and who may have them, decided by PostgreSQL.
 *
 * The brief: "Treat exact household address/coordinates as sensitive. Never
 * expose them through public/anonymous queries." In this schema that is not a
 * policy on a row — `owners.household_location` has its SELECT privilege
 * REVOKED, so naming the column turns the whole query into a 42501 for anybody
 * without the grant, and the coordinates come back only through an
 * entitlement-checked function.
 *
 * ## Why this test needs an intermediate capability state
 *
 * Grant report export to field personnel and withhold the default exact
 * location permission. That reaches the coordinate redaction check.
 *
 * The fixtures suite asserts this against a TypeScript branch. Here it is the
 * column privilege and `has_capability()` reading a real grant row, which is
 * the version that has to hold in the pilot.
 */

const FIELD = ACCOUNTS.field_personnel;

test.describe("a report exported by someone who may not see exact locations", () => {
  test.use({ storageState: statePath("administrator") });

  test("has its coordinates withheld, and says so rather than omitting the column", async ({
    page,
    browser,
  }) => {
    await page.goto("/users");

    const card = page.getByRole("listitem").filter({ hasText: FIELD.name }).first();
    await card.getByRole("button", { name: "Permission exception" }).click();
    await card.getByLabel("Permission").selectOption("export_reports");
    await card.getByLabel("Reason").fill("Compiling the weekly count for the city office.");
    await card.getByRole("button", { name: "Save exception" }).click();

    await expect(page.getByText(/now holds export_reports/)).toBeVisible();

    try {
      await card.getByLabel("Permission").selectOption("view_exact_location");
      await card.getByLabel("Direction").selectOption("false");
      await card.getByLabel("Reason").fill("Test report exports without exact coordinates.");
      await card.getByRole("button", { name: "Save exception" }).click();
      await expect(
        card.getByTestId("capability-exception").filter({ hasText: "view_exact_location" }),
      ).toContainText("withheld");

      const asField = await browser.newContext({ storageState: statePath("field_personnel") });

      try {
        const response = await asField.request.get("/api/reports/owners");

        // Allowed through the door: the exception is real and the database honours it.
        expect(response.status(), await response.text()).toBe(200);

        const csv = await response.text();

        /*
          The column SURVIVES and the value does not. A report whose shape
          depended on who asked would be a different file for every reader, and
          the office would have no single format to work with.
        */
        expect(csv).toContain("longitude");
        expect(csv).toContain("restricted");

        /*
          Asserted against the RAW BYTES, because a CSV leaves the system
          permanently — once it is on a memory stick, nothing this application
          does can take a coordinate back out of it.

          Matched on shape rather than on a seeded literal: a fixed string would
          be a negative assertion that starts passing for free the day somebody
          edits the seed, which is exactly what check-negative-assertions.mjs
          exists to catch. Cagayan de Oro sits near 124.6E, 8.4N.
        */
        expect(csv).not.toMatch(/124\.\d{3}/);
        expect(csv).not.toMatch(/\b8\.\d{3}/);
      } finally {
        await asField.close();
      }
    } finally {
      // --- Always put the register back. One shared database. ---
      await page.goto("/users");
      const cleanup = page.getByRole("listitem").filter({ hasText: FIELD.name }).first();
      for (const capability of ["export_reports", "view_exact_location"]) {
        const entry = cleanup.getByTestId("capability-exception").filter({ hasText: capability });
        if (await entry.count())
          await entry.getByRole("button", { name: "Remove exception" }).click();
      }
      await expect(cleanup.getByTestId("capability-exception")).toHaveCount(0);
    }
  });
});

test.describe("a report exported by an administrator", () => {
  test.use({ storageState: statePath("administrator") });

  /**
   * The positive control.
   *
   * Without it, a redaction that simply blanked the column for everyone would
   * pass the test above, and the office would quietly lose the coordinates it
   * is entitled to.
   */
  test("carries the coordinates, because they hold view_exact_location", async ({ request }) => {
    const response = await request.get("/api/reports/owners");
    expect(response.status()).toBe(200);

    const csv = await response.text();

    expect(csv).toContain("longitude");
    expect(csv).toMatch(/124\.\d{3}/);
    expect(csv).not.toContain("restricted");
  });
});
