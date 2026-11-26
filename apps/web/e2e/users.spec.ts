import { test, expect, type Page } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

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
const FIELD = "Jonas Uy";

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
  await page.context().addCookies([{ name: "identipet_dev_role", value: role, url: APP_ORIGIN }]);
}

async function viewAsSpare(page: Page) {
  await page.context().addCookies([
    { name: "identipet_dev_role", value: "field_personnel", url: APP_ORIGIN },
    { name: "identipet_dev_profile", value: SPARE_FIELD_ID, url: APP_ORIGIN },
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
    await expect(card(page, FIELD)).toContainText("view_exact_location");
    await expect(card(page, FIELD)).not.toContainText("register_records");
    const field = card(page, FIELD);
    await field.getByRole("button", { name: "Permission exception" }).click();
    await expect(
      field.getByLabel("Permission").locator('option[value="register_records"]'),
    ).toHaveCount(1);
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
  async function setException(
    page: Page,
    name: string,
    capability: string,
    reason: string,
    granted: boolean,
  ) {
    await page.goto("/users");
    const target = card(page, name);
    await target.getByRole("button", { name: "Permission exception" }).click();
    await target.getByLabel("Permission").selectOption(capability);
    await target.getByLabel("Direction").selectOption(String(granted));
    await target.getByLabel("Reason").fill(reason);
    await target.getByRole("button", { name: "Save exception" }).click();
    await expect(
      target.getByTestId("capability-exception").filter({ hasText: capability }),
    ).toContainText(granted ? "granted" : "withheld");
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
    await setException(
      page,
      SPARE_FIELD,
      "view_aggregate_map",
      "Reviewing coverage gaps during the pilot.",
      true,
    );

    try {
      await setException(
        page,
        SPARE_FIELD,
        "view_exact_location",
        "Test access without exact coordinates.",
        false,
      );
      await viewAsSpare(page);
      const response = await page.request.get(
        "/api/map/households?west=124.5&south=8.4&east=124.8&north=8.6",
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
    await setException(
      page,
      SPARE_FIELD,
      "export_reports",
      "Compiling the weekly count for the city office.",
      true,
    );

    try {
      await setException(
        page,
        SPARE_FIELD,
        "view_exact_location",
        "Test access without exact coordinates.",
        false,
      );
      await viewAsSpare(page);
      const response = await page.request.get("/api/reports/owners");
      expect(response.status()).toBe(200);

      const csv = await response.text();

      // The columns stay, so the file shape does not depend on who asked —
      // but the values are withheld rather than filled in.
      expect(csv).toContain("longitude");
      expect(csv).toContain("restricted");
      // A CSV leaves the system permanently. Assert on the raw bytes.
      expect(csv).not.toMatch(/124\.\d{3}/);
      expect(csv).not.toMatch(/\b8\.\d{3}/);
    } finally {
      await backToAdmin(page);
      await clearExceptions(page, SPARE_FIELD);
    }
  });
});

/**
 * Creating accounts and resetting passwords.
 *
 * The sign-in page has always told staff that "accounts are created by an
 * administrator". Until these existed, no administrator could — adding the
 * fifth person to the office meant editing a seed file. These check the parts
 * that are this application's decisions rather than Supabase Auth's: who is
 * allowed to do it, that a reason is required, that a refusal leaves nothing
 * behind, and that the one-time password is shown exactly once.
 *
 * What they cannot check, on fixtures: that the credential works. There is no
 * auth service behind this backend. Signing in with a generated password was
 * verified against a live database by hand — see HANDOFF.md §12.0.
 */
/**
 * The create-account form, and the server's answer inside it.
 *
 * Scoped rather than page-wide for two reasons: Next renders its own route
 * announcer with role="alert", so a bare getByRole("alert") is a strict-mode
 * violation that has nothing to do with this form; and the submit button
 * shares its label with nothing else only while the panel is open.
 */
function createPanel(page: Page) {
  return page.locator("form").filter({ hasText: "Create account" });
}

/**
 * A name nothing else in the run has used.
 *
 * The fixture store is shared and lives for the whole run, including retries,
 * so a fixed name passes once and then refuses itself as a duplicate on the
 * second attempt — which looks exactly like the feature being broken.
 */
function uniqueStaff(suffix: string) {
  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  return { name: `Marisol Ibañez ${suffix}${stamp}`, email: `marisol.${suffix}${stamp}@cdo.local` };
}

test.describe("creating a staff account", () => {
  test("the form is not offered to staff who cannot administer users", async ({ page }) => {
    await viewAs(page, "veterinary_staff");
    await page.goto("/users");

    await expect(page.getByText("You do not have access")).toBeVisible();
    await expect(page.getByRole("button", { name: "Add account" })).toHaveCount(0);
  });

  test("an account is created and its password shown once", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/users");

    const staff = uniqueStaff("a");

    await page.getByRole("button", { name: "Add account" }).click();
    await page.getByLabel("Name").fill(staff.name);
    await page.getByLabel("Email address").fill(staff.email);
    await page.getByLabel("Role").selectOption("field_personnel");
    await page
      .getByLabel("Reason")
      .fill("Joining the barangay survey team for the pilot's second month.");

    await createPanel(page).getByRole("button", { name: "Create account" }).click();

    await expect(createPanel(page).getByRole("alert")).toContainText(/can now sign in/);

    /*
      The credential is shown, and shown as a credential — the same warning
      card the tag payload uses, so somebody who has met one recognises the
      other. Asserting on the shape rather than the value, because the value
      is random by design.
    */
    const secret = page.getByLabel(`One-time password for ${staff.email}`);
    await expect(secret).toBeVisible();
    await expect(secret).toHaveText(/^[A-Z0-9]{4}(-[A-Z0-9]{4}){3}$/);

    // And the person is now in the list, with the role they were given.
    await expect(card(page, staff.name)).toContainText("Field Personnel");
  });

  test("a second account for the same person is refused, and adds nobody", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/users");

    const staff = uniqueStaff("b");

    // Create them once, so the duplicate below is genuinely a duplicate
    // rather than depending on another test having run first.
    await page.getByRole("button", { name: "Add account" }).click();
    await page.getByLabel("Name").fill(staff.name);
    await page.getByLabel("Email address").fill(staff.email);
    await page.getByLabel("Reason").fill("First registration of this staff member.");
    await createPanel(page).getByRole("button", { name: "Create account" }).click();
    await expect(createPanel(page).getByRole("alert")).toContainText(/can now sign in/);

    const before = await page.getByRole("listitem").count();

    /*
      A DIFFERENT name on the same address, which is the point.

      Reusing both fields would pass whether the backend keys the refusal on
      the email or on the display name, and the fixture backend keyed it on the
      name for a while — refusing two staff who share a name and accepting two
      who share an address, the real rule backwards in both directions, while
      this test went green.
    */
    await page.getByLabel("Name").fill(`${staff.name} (second)`);
    await page.getByLabel("Email address").fill(staff.email);
    await page.getByLabel("Reason").fill("Deliberate duplicate, to check the refusal is clean.");
    await createPanel(page).getByRole("button", { name: "Create account" }).click();

    await expect(createPanel(page).getByRole("alert")).toContainText(/already exists/);
    // No half-created account: the list is exactly as long as it was.
    await expect(page.getByRole("listitem")).toHaveCount(before);
  });

  /**
   * The other half of the same rule, and the one nothing was checking.
   *
   * Two staff members may share a name — a municipal office is exactly where
   * that happens — and refusing the second would be a defect an administrator
   * could not work around, because the name is not what identifies an account.
   */
  test("two staff who share a name are both allowed, on different addresses", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/users");

    const first = uniqueStaff("twin1");
    const second = uniqueStaff("twin2");
    const sharedName = `Maria Santos ${Date.now()}`;

    // Opened once: the panel stays open after a success, so the toggle then
    // reads "Cancel" and clicking it again would close the form.
    await page.getByRole("button", { name: "Add account" }).click();

    for (const staff of [first, second]) {
      await page.getByLabel("Name").fill(sharedName);
      await page.getByLabel("Email address").fill(staff.email);
      await page.getByLabel("Reason").fill("Two staff members who happen to share a name.");
      await createPanel(page).getByRole("button", { name: "Create account" }).click();

      await expect(createPanel(page).getByRole("alert")).toContainText(/can now sign in/);
    }

    await expect(page.getByRole("listitem").filter({ hasText: sharedName })).toHaveCount(2);
  });

  /**
   * The one thing that must never reach the audit log.
   *
   * "Who created this account, when, and why" is what an auditor needs. The
   * credential itself would turn the log into the most valuable thing in the
   * system and the least protected — it is readable by anybody holding
   * view_audit_log, which is a wider set than the administrators who can
   * create accounts, and it is kept forever.
   *
   * This asserts against the ACTUAL password that was just issued, not a
   * fixed string. A literal here would be a negative assertion that passes
   * because nothing in the system ever says it — the exact shape
   * check-negative-assertions.mjs exists to catch.
   */
  test("the issued password is nowhere in the audit log", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/users");

    const staff = uniqueStaff("audit");
    const reason = "Checking that the credential never reaches the audit trail.";

    await page.getByRole("button", { name: "Add account" }).click();
    await page.getByLabel("Name").fill(staff.name);
    await page.getByLabel("Email address").fill(staff.email);
    await page.getByLabel("Reason").fill(reason);
    await createPanel(page).getByRole("button", { name: "Create account" }).click();

    const secret = page.getByLabel(`One-time password for ${staff.email}`);
    await expect(secret).toBeVisible();

    const issued = (await secret.textContent())?.trim() ?? "";
    // If this were empty the assertion below would prove nothing at all.
    expect(issued).toMatch(/^[A-Z0-9]{4}(-[A-Z0-9]{4}){3}$/);

    await page.goto("/audit");

    const entry = page
      .getByTestId("audit-entry")
      .filter({ hasText: "Account created" })
      .filter({ hasText: reason })
      .first();

    // The event is recorded...
    await expect(entry).toBeVisible();
    // ...and the credential is not, anywhere on the page.
    await expect(page.locator("body")).not.toContainText(issued);
    // Nor is either half of it, in case a formatter ever splits the groups.
    await expect(page.locator("body")).not.toContainText(issued.split("-")[0]!);
  });

  test("a reason is required, as it is for every other change here", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/users");

    const staff = uniqueStaff("c");

    await page.getByRole("button", { name: "Add account" }).click();
    await page.getByLabel("Name").fill(staff.name);
    await page.getByLabel("Email address").fill(staff.email);
    await page.getByLabel("Reason").fill("why");
    await createPanel(page).getByRole("button", { name: "Create account" }).click();

    await expect(page.getByText(/at least 10 characters/)).toBeVisible();
  });
});

test.describe("resetting a password", () => {
  test("issues a new one-time password and says it ends their sessions", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/users");

    const target = card(page, SPARE_FIELD);
    await target.getByRole("button", { name: "Reset password" }).click();

    // The consequence is stated before the button is pressed, not after.
    await expect(target).toContainText(/signs them out everywhere/);

    await target.getByLabel("Reason").fill("They forgot it and cannot get in this morning.");
    await submitIn(page, SPARE_FIELD, "Reset password").click();

    await expect(refusalIn(page, SPARE_FIELD)).toContainText(/signed out everywhere/);
    await expect(target.getByLabel(new RegExp(`One-time password for ${SPARE_FIELD}`))).toHaveText(
      /^[A-Z0-9]{4}(-[A-Z0-9]{4}){3}$/,
    );
  });

  test("a reset without a substantive reason is refused", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/users");

    const target = card(page, SPARE_FIELD);
    await target.getByRole("button", { name: "Reset password" }).click();
    await target.getByLabel("Reason").fill("lost");
    await submitIn(page, SPARE_FIELD, "Reset password").click();

    await expect(page.getByText(/at least 10 characters/)).toBeVisible();
  });
});
