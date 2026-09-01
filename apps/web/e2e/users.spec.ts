import { test, expect, type Page } from "@playwright/test";

/**
 * Staff administration.
 *
 * The self-lockout guards matter more than the feature. With a single
 * administrator — the realistic state of a pilot — demoting or deactivating
 * yourself locks the whole office out of user administration with no path back
 * that does not involve editing the database by hand.
 *
 * These tests run SERIALLY. They mutate shared server state that every other
 * spec's role switching depends on; running them in parallel would let one
 * test deactivate an account another test is signed in as.
 */

test.describe.configure({ mode: "serial" });

const ADMIN = "Ana Reyes";
const FIELD = "Jonas Delacruz";

/**
 * A second Field Personnel, existing only to be granted and revoked.
 *
 * Every other spec asserts what a Field person may do, against the shared
 * in-memory store. Granting a capability to Jonas changed those answers for
 * whichever spec happened to be mid-request in another worker or project.
 * Lorna is asserted about nowhere else, so the grants below cannot reach them.
 */
const SPARE_FIELD = "Lorna Vergara";
const SPARE_FIELD_ID = "a0000000-0000-4000-8000-000000000004";

async function viewAs(page: Page, role: "administrator" | "veterinary_staff" | "field_personnel") {
  await page
    .context()
    .addCookies([{ name: "identipet_dev_role", value: role, url: "http://localhost:3000" }]);
}

async function viewAsSpare(page: Page) {
  await page.context().addCookies([
    { name: "identipet_dev_role", value: "field_personnel", url: "http://localhost:3000" },
    { name: "identipet_dev_profile", value: SPARE_FIELD_ID, url: "http://localhost:3000" },
  ]);
}

async function backToAdmin(page: Page) {
  // Clear the profile pin, or the role cookie is ignored and we stay Lorna.
  await page.context().clearCookies({ name: "identipet_dev_profile" });
  await viewAs(page, "administrator");
}

function card(page: Page, name: string) {
  return page.getByRole("listitem").filter({ hasText: name }).first();
}

/**
 * The submit button inside an opened panel.
 *
 * Scoped to the form, never `.last()`. Before the panel renders there is only
 * ONE button with that label — the toggle — so `.last()` resolves to the
 * toggle and clicks the panel shut instead of submitting. That raced under
 * full parallel load and produced an intermittent failure.
 */
function submitIn(page: Page, name: string, label: string) {
  return card(page, name).locator("form").getByRole("button", { name: label });
}

/**
 * The server's answer, not the form's standing warning.
 *
 * Each self-targeting panel also renders a static explanatory paragraph with
 * the SAME wording, before anything is submitted. A bare getByText matched
 * that paragraph and passed on its first poll — so these tests went green
 * whether or not the server action actually refused. The intermittent failure
 * was the assertion catching BOTH elements once the response landed: a strict
 * mode violation that was the only visible symptom of a test asserting nothing.
 *
 * Only the action result carries role="alert". Assert on that.
 */
function refusalIn(page: Page, name: string) {
  return card(page, name).getByRole("alert");
}

test.describe("access", () => {
  test("only manage_users reaches the screen", async ({ page }) => {
    await viewAs(page, "veterinary_staff");
    await page.goto("/users");
    await expect(page.getByRole("heading", { name: "You do not have access" })).toBeVisible();
  });

  test("administrators see effective permissions, not role defaults", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/users");

    await expect(card(page, ADMIN)).toContainText("manage_users");
    // Field Personnel hold nothing by default, and the screen explains why
    // rather than showing an unexplained blank.
    await expect(card(page, FIELD)).toContainText("earn exact-location access");
  });
});

test.describe("self-lockout guards", () => {
  test("an administrator cannot demote themselves", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/users");

    const self = card(page, ADMIN);
    await self.getByRole("button", { name: "Change role" }).click();
    await self.getByLabel("Role").selectOption("field_personnel");
    await self.getByLabel("Reason").fill("Attempting to demote myself for testing.");
    await submitIn(page, ADMIN, "Change role").click();

    await expect(refusalIn(page, ADMIN)).toHaveText(/cannot demote yourself/);
    // And nothing changed.
    await expect(self).toContainText("Administrator");
  });

  test("an administrator cannot deactivate themselves", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/users");

    const self = card(page, ADMIN);
    await self.getByRole("button", { name: "Deactivate" }).click();
    await self.getByLabel("Reason").fill("Attempting to deactivate myself for testing.");
    await submitIn(page, ADMIN, "Deactivate").click();

    await expect(refusalIn(page, ADMIN)).toHaveText(/cannot deactivate your own account/);
    await expect(self).toContainText("Active");
  });

  test("an administrator cannot revoke their own manage_users", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/users");

    const self = card(page, ADMIN);
    await self.getByRole("button", { name: "Permission exception" }).click();
    await self.getByLabel("Permission").selectOption("manage_users");
    await self.getByLabel("Direction").selectOption("false");
    await self.getByLabel("Reason").fill("Attempting to revoke my own admin rights.");
    await self.getByRole("button", { name: "Save exception" }).click();

    await expect(refusalIn(page, ADMIN)).toHaveText(/cannot revoke your own user-administration/);
  });
});

test.describe("reasons are mandatory", () => {
  test("a role change without a substantive reason is refused", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/users");

    const target = card(page, FIELD);
    await target.getByRole("button", { name: "Change role" }).click();
    await target.getByLabel("Role").selectOption("veterinary_staff");
    await target.getByLabel("Reason").fill("why");
    await submitIn(page, FIELD, "Change role").click();

    await expect(page.getByText(/at least 10 characters/)).toBeVisible();
  });
});

test.describe("permission exceptions take effect", () => {
  test("granting export_reports actually changes what the API allows", async ({ page }) => {
    // Granted to the spare profile, not to Dr. Santos. reports.spec.ts asserts
    // that veterinary staff receive 403 from this exact endpoint, and it runs
    // in parallel against the same store — granting the real vet the
    // capability made that assertion fail depending on timing.
    await viewAsSpare(page);
    expect((await page.request.get("/api/reports/owners")).status()).toBe(403);

    await backToAdmin(page);
    await page.goto("/users");

    const target = card(page, SPARE_FIELD);
    await target.getByRole("button", { name: "Permission exception" }).click();
    await target.getByLabel("Permission").selectOption("export_reports");
    await target.getByLabel("Direction").selectOption("true");
    await target.getByLabel("Reason").fill("Covering for the administrator during pilot review.");
    await target.getByRole("button", { name: "Save exception" }).click();

    await expect(page.getByText(/now holds export_reports/)).toBeVisible();

    await viewAsSpare(page);
    expect((await page.request.get("/api/reports/owners")).status()).toBe(200);

    // Remove it again and the role default returns.
    await backToAdmin(page);
    await page.goto("/users");
    await card(page, SPARE_FIELD).getByRole("button", { name: "Remove exception" }).click();
    // The row disappearing IS the confirmation — there is no toast, and the
    // outcome is what matters rather than a message about it.
    await expect(card(page, SPARE_FIELD).getByTestId("capability-exception")).toHaveCount(0);

    await viewAsSpare(page);
    expect((await page.request.get("/api/reports/owners")).status()).toBe(403);
    await backToAdmin(page);
  });

  test("the change is audited with its reason", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/users");

    const reason = "Temporary cover while the administrator is on leave.";
    // The spare profile again: granting view_aggregate_map to Jonas changes
    // what api-map.spec.ts sees for Field Personnel while it is running.
    const field = card(page, SPARE_FIELD);
    await field.getByRole("button", { name: "Permission exception" }).click();
    await field.getByLabel("Permission").selectOption("view_aggregate_map");
    await field.getByLabel("Reason").fill(reason);
    await field.getByRole("button", { name: "Save exception" }).click();
    await expect(page.getByText(/now holds view_aggregate_map/)).toBeVisible();

    await page.goto("/audit");
    const entry = page
      .getByTestId("audit-entry")
      .filter({ hasText: "Permission granted" })
      .filter({ hasText: reason })
      .first();
    await expect(entry).toBeVisible();

    // Clean up so later runs start from the role default.
    await page.goto("/users");
    await card(page, SPARE_FIELD).getByRole("button", { name: "Remove exception" }).click();
    await expect(card(page, SPARE_FIELD).getByTestId("capability-exception")).toHaveCount(0);
  });
});

/**
 * Enforcement of the INTERMEDIATE capability states.
 *
 * No seeded role holds `view_aggregate_map` without `view_exact_location`, or
 * `export_reports` without `view_exact_location`. So every test of those
 * endpoints used a role that failed every gate at once, and each gate masked
 * the others: deleting any single one changed no test's outcome. A mutation
 * sweep (`node scripts/mutation-check.mjs`) found three such guards passing
 * while broken.
 *
 * The capability model exists precisely so these in-between states are
 * reachable. These tests construct them and assert the behaviour each gate is
 * individually responsible for.
 *
 * They live here, in the serial single-project spec, because they mutate
 * global staff state — the same reason the rest of this file does.
 */
test.describe("capability exceptions are enforced at the boundary they name", () => {
  async function grant(page: Page, name: string, capability: string, reason: string) {
    await page.goto("/users");
    const target = card(page, name);
    await target.getByRole("button", { name: "Permission exception" }).click();
    await target.getByLabel("Permission").selectOption(capability);
    await target.getByLabel("Reason").fill(reason);
    await target.getByRole("button", { name: "Save exception" }).click();
    await expect(page.getByText(new RegExp(`now holds ${capability}`))).toBeVisible();
  }

  async function clearExceptions(page: Page, name: string) {
    await page.goto("/users");
    const target = card(page, name);
    const remove = target.getByRole("button", { name: "Remove exception" });

    // Wait on the count actually dropping rather than on a timer: the row is
    // removed by a server round trip, and a fixed sleep would either be dead
    // time or a race depending on the machine.
    for (let n = await remove.count(); n > 0; n = await remove.count()) {
      await remove.first().click();
      await expect(remove).toHaveCount(n - 1);
    }
    await expect(target.getByTestId("capability-exception")).toHaveCount(0);
  }

  test("map access alone does not reveal exact points", async ({ page }) => {
    await viewAs(page, "administrator");
    await grant(
      page,
      SPARE_FIELD,
      "view_aggregate_map",
      "Reviewing coverage gaps during the pilot.",
    );

    try {
      await viewAsSpare(page);
      const response = await page.request.get(
        "/api/map/households?west=120.9&south=14.5&east=121.1&north=14.7",
      );

      // Still refused — but by the SECOND gate now, and the message says so.
      // Exact points are a separate entitlement from seeing the map exists.
      expect(response.status()).toBe(403);
      expect((await response.json()).message).toContain("exact household locations");
    } finally {
      await backToAdmin(page);
      await clearExceptions(page, SPARE_FIELD);
    }
  });

  test("export access alone does not reveal coordinates", async ({ page }) => {
    await viewAs(page, "administrator");
    await grant(
      page,
      SPARE_FIELD,
      "export_reports",
      "Compiling the weekly count for the city office.",
    );

    try {
      await viewAsSpare(page);
      const response = await page.request.get("/api/reports/owners");
      expect(response.status()).toBe(200);

      const csv = await response.text();

      // The columns stay, so the file shape does not depend on who asked —
      // but the values are withheld rather than filled in.
      expect(csv).toContain("longitude");
      expect(csv).toContain("restricted");
      // A CSV leaves the system permanently. Assert on the raw bytes.
      expect(csv).not.toMatch(/12[01]\.\d{3}/);
      expect(csv).not.toMatch(/1[45]\.\d{3}/);
    } finally {
      await backToAdmin(page);
      await clearExceptions(page, SPARE_FIELD);
    }
  });
});
