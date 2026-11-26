import { test, expect } from "@playwright/test";
import { ACCOUNTS, statePath } from "./support/accounts";

/**
 * Exact household coordinates over the map endpoint, decided by PostgreSQL.
 *
 * Two capabilities, deliberately separate:
 *
 *   * `view_aggregate_map` — may this person open the map at all?
 *   * `view_exact_location` — may they see precise points?
 *
 * The gap between them is the interesting state and the one no seeded role
 * occupies. Administrators and veterinary staff hold both, so their answer
 * proves nothing about the second gate; field personnel hold neither, so they
 * are refused at the first and never reach it. Every role passes or fails both
 * at once, and each gate hides the other.
 *
 * The same shape as the report redaction, and worth testing separately, because
 * these are different code paths reaching the same coordinates: a CSV built in
 * TypeScript from a column whose SELECT privilege is revoked, and an RPC that
 * re-checks both capabilities in SQL. A regression in one says nothing about
 * the other.
 *
 * This is also the endpoint the brief's constraint is really about — "never
 * expose them through public/anonymous queries" — so the anonymous case is
 * asserted here too, against the real server rather than the fixtures mock of
 * one.
 */

const BOUNDS = "west=124.5&south=8.4&east=124.8&north=8.6";
const FIELD = ACCOUNTS.field_personnel;

test.describe("the household map", () => {
  test.use({ storageState: statePath("administrator") });

  test("gives an administrator the points, because they hold both capabilities", async ({
    request,
  }) => {
    const response = await request.get(`/api/map/households?${BOUNDS}`);
    expect(response.status(), await response.text()).toBe(200);

    const body = await response.text();

    // Cagayan de Oro sits near 124.6E, 8.4N. Matched on shape, not on a seeded
    // literal, so this cannot start passing for free when the seed changes.
    expect(body).toMatch(/124\.\d{3}/);
  });

  test("is refused to somebody without the map capability", async ({ browser }) => {
    const asField = await browser.newContext({ storageState: statePath("field_personnel") });
    try {
      const response = await asField.request.get(`/api/map/households?${BOUNDS}`);

      // The FIRST gate: they may not open the map at all.
      expect(response.status()).toBe(403);
      expect(await response.text()).toContain("do not have access to the household map");
    } finally {
      await asField.close();
    }
  });

  /**
   * The state no seeded role occupies, and the only one in which the second
   * gate is even reachable.
   */
  test("refuses exact points to somebody who may see the map but not locations", async ({
    page,
    browser,
  }) => {
    await page.goto("/users");

    const card = page.getByRole("listitem").filter({ hasText: FIELD.name }).first();
    await card.getByRole("button", { name: "Permission exception" }).click();
    await card.getByLabel("Permission").selectOption("view_aggregate_map");
    await card.getByLabel("Reason").fill("Reviewing coverage for the barangay survey.");
    await card.getByRole("button", { name: "Save exception" }).click();

    await expect(page.getByText(/now holds view_aggregate_map/)).toBeVisible();

    try {
      await card.getByLabel("Permission").selectOption("view_exact_location");
      await card.getByLabel("Direction").selectOption("false");
      await card.getByLabel("Reason").fill("Test the map without exact-location access.");
      await card.getByRole("button", { name: "Save exception" }).click();
      await expect(
        card.getByTestId("capability-exception").filter({ hasText: "view_exact_location" }),
      ).toContainText("withheld");

      const asField = await browser.newContext({ storageState: statePath("field_personnel") });
      try {
        const response = await asField.request.get(`/api/map/households?${BOUNDS}`);

        /*
          Through the first gate and stopped at the second, with a message that
          says which — "you cannot open this" and "you can open it but not see
          precise points" are different situations, and telling somebody the
          wrong one sends them to argue about the wrong permission.
        */
        expect(response.status()).toBe(403);

        const body = await response.text();
        expect(body).toContain("exact household locations");
        expect(body).not.toContain("do not have access to the household map");

        // And no coordinates leaked in the refusal itself.
        expect(body).not.toMatch(/124\.\d{3}/);
      } finally {
        await asField.close();
      }
    } finally {
      await page.goto("/users");
      const cleanup = page.getByRole("listitem").filter({ hasText: FIELD.name }).first();
      for (const capability of ["view_aggregate_map", "view_exact_location"]) {
        const entry = cleanup.getByTestId("capability-exception").filter({ hasText: capability });
        if (await entry.count())
          await entry.getByRole("button", { name: "Remove exception" }).click();
      }
      await expect(cleanup.getByTestId("capability-exception")).toHaveCount(0);
    }
  });
});

test.describe("an anonymous request", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  /**
   * The brief's own words: "Never expose them through public/anonymous
   * queries." Asserted against the real server, where the answer depends on
   * there being no JWT at all rather than on a TypeScript branch.
   */
  test("gets nothing from the map endpoint", async ({ request }) => {
    const response = await request.get(`/api/map/households?${BOUNDS}`);

    expect(response.status()).toBe(401);
    expect(await response.text()).not.toMatch(/124\.\d{3}/);
  });
});
